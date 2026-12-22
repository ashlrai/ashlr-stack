import {
  type ServiceEntry,
  hasConfig,
  readConfig,
  resolveConfigPath,
} from "@ashlr/stack-core/config";
import { scanSource } from "@ashlr/stack-core/detect-source";
import {
  ConfigNotFoundError,
  enclosingProjectRoot,
  explainUnexpected,
} from "@ashlr/stack-core/errors";
import { formatJson } from "@ashlr/stack-core/json-file";
import {
  INIT_STEP,
  INSTALL_STEP,
  enterRootStep,
  formatNextStep,
} from "@ashlr/stack-core/next-step";
import { isPhantomInstalled, listSecrets, readVault } from "@ashlr/stack-core/phantom";
import { addService } from "@ashlr/stack-core/pipeline";
import { getProvider } from "@ashlr/stack-core/providers";
import type { ProviderContext } from "@ashlr/stack-core/providers/_base";
import { collectRevealRefusals } from "@ashlr/stack-core/providers/_helpers";
import { listProjects } from "@ashlr/stack-core/registry";
import { defineCommand } from "citty";
import { EXIT_CODES } from "../exit-codes.ts";
import { runAgentPreflight } from "../lib/agent-preflight.ts";
import {
  CONFIG_CHECK,
  ecosystemEnvelope,
  errorEnvelope,
  fixEnvelope,
  installEnvelope,
  reconcileEnvelope,
  reportsEnvelope,
} from "../lib/doctor-envelope.ts";
import {
  FixUsageError,
  formatFixReport,
  parseApplyArg,
  parseListArg,
  runDoctorFix,
} from "../lib/doctor-fix.ts";
import { InstallUsageError, formatInstallReport, runDoctorInstall } from "../lib/doctor-install.ts";
import { checkRepos, warnIfGithubUnavailable } from "../lib/doctor-repos.ts";
import { checkEcosystem, ecosystemNextSteps, formatEcosystem } from "../lib/ecosystem.ts";
import { colors, intro, logEvent, outro, outroError, prompts, spinnerBridge } from "../ui.ts";

interface ServiceCheck {
  name: string;
  status: "ok" | "warn" | "error" | "unchecked";
  detail?: string;
  latencyMs?: number;
}

interface DoctorReport {
  project: string;
  path: string;
  services: ServiceCheck[];
}

/**
 * Phantom Secrets >= 0.7.3 reveals values only into an attached terminal, so a
 * healthcheck that needs a stored token cannot read it from here. Such a
 * service is reported `unchecked` (stored, not verified), never "missing".
 */
const UNREADABLE_DETAIL =
  "stored in Phantom; live check skipped because Phantom reveals values only in an attached terminal (run `phantom validate --check-all` there)";

interface ReconcileReport {
  configured: string[];
  detected: string[];
  orphans: string[];
  untracked: string[];
}

export const doctorCommand = defineCommand({
  meta: {
    name: "doctor",
    description: "Verify every service is reachable and credentials are valid.",
  },
  args: {
    fix: {
      type: "boolean",
      default: false,
      description: "Attempt to auto-remediate by re-running `stack add` for failing services.",
    },
    all: {
      type: "boolean",
      default: false,
      description: "Run doctor across every registered project on this machine.",
    },
    json: {
      type: "boolean",
      default: false,
      description: "Emit machine-readable JSON (exit 0/1 on pass/fail). CI-friendly.",
    },
    ecosystem: {
      type: "boolean",
      default: false,
      description:
        "Show installed and missing Ashlr tools, with a fix for each missing tool. Read-only; never fails.",
    },
    install: {
      // Citty has no optional string values. Parse tool lists from rawArgs below;
      // valueOptional keeps findUnknownFlag from refusing the following names.
      type: "boolean",
      valueOptional: true,
      description:
        "With --ecosystem: print install commands for missing or outdated companions (optional comma list: phantom, locus, lexicon, ashlr-md). Runs nothing without --apply.",
    },
    apply: {
      type: "boolean",
      valueOptional: true,
      description:
        "With --ecosystem --fix or --install: run the step for these tools only (comma list, e.g. lexicon). Required per tool.",
    },
    repos: {
      type: "boolean",
      default: false,
      description: "Check default-branch CI and open PR counts across seven Ashlr repos via gh.",
    },
    reconcile: {
      type: "boolean",
      default: false,
      description: "Check whether .stack.toml services are still present in source code.",
    },
  },
  async run({ args, rawArgs }) {
    const json = Boolean(args.json);
    const reconcile = Boolean(args.reconcile);
    const apply = parseApplyArg(rawArgs);
    const install = parseListArg(rawArgs, "--install");
    const usage = (message: string) => {
      if (json) process.stdout.write(`${JSON.stringify(errorEnvelope(message))}\n`);
      else process.stderr.write(`${colors.red(`[stack doctor] ${message}`)}\n`);
      process.exitCode = EXIT_CODES.ERROR;
    };

    if (args.repos) {
      if (
        args.ecosystem ||
        args.fix ||
        args.all ||
        reconcile ||
        install !== undefined ||
        apply !== undefined
      ) {
        usage("--repos may only be combined with --json");
        return;
      }
      const report = await checkRepos();
      warnIfGithubUnavailable(
        report.repos.map((repo) => repo.default_branch === null),
        "gh",
      );
      if (json) process.stdout.write(formatJson(report));
      else
        for (const repo of report.repos)
          console.log(`${repo.repo}: ${repo.detail}; open PRs: ${repo.open_pr_count ?? "unknown"}`);
      process.exitCode = report.status === "fail" ? EXIT_CODES.ERROR : EXIT_CODES.OK;
      return;
    }

    // --ecosystem --install: print install commands (product call (a));
    // --apply <tools> runs them for the named tools only.
    if (install !== undefined) {
      if (!args.ecosystem || args.fix) {
        usage(
          "--install works with --ecosystem and without --fix (e.g. stack doctor --ecosystem --install)",
        );
        return;
      }
      try {
        const report = await runDoctorInstall(install, apply, {
          progress: json ? undefined : (line) => process.stderr.write(`${line}\n`),
        });
        if (json) process.stdout.write(formatJson(installEnvelope(report)));
        else {
          console.log(colors.bold(`Ashlr ecosystem doctor --install (${report.mode})`));
          for (const line of formatInstallReport(report)) console.log(line);
        }
        if (report.outcome?.stopped_at) process.exitCode = EXIT_CODES.ERROR;
      } catch (err) {
        if (!(err instanceof InstallUsageError)) throw err;
        usage(err.message);
      }
      return;
    }

    // --ecosystem --fix: companions' own `doctor --fix`, gated on their
    // handshake capability. Preview by default; --apply needs named tools.
    if (args.ecosystem && args.fix) {
      try {
        const report = await runDoctorFix(apply);
        if (json) process.stdout.write(formatJson(fixEnvelope(report)));
        else {
          console.log(colors.bold(`Ashlr ecosystem doctor --fix (${report.mode})`));
          for (const line of formatFixReport(report)) console.log(line);
        }
        if (report.stopped_at) process.exitCode = EXIT_CODES.ERROR;
      } catch (err) {
        if (!(err instanceof FixUsageError)) throw err;
        usage(err.message);
      }
      return;
    }
    if (apply !== undefined) {
      usage(
        "--apply only works with --ecosystem --fix or --ecosystem --install (e.g. stack doctor --ecosystem --fix --apply lexicon)",
      );
      return;
    }

    // --ecosystem: which Ashlr tools are installed. Needs no .stack.toml and
    // never fails the run: a missing or older tool is just reported.
    if (args.ecosystem) {
      const tools = await checkEcosystem();
      if (json)
        process.stdout.write(
          formatJson(
            ecosystemEnvelope({ ecosystem: tools, next_steps: ecosystemNextSteps(tools) }),
          ),
        );
      else {
        console.log(colors.bold("Ashlr ecosystem"));
        for (const line of formatEcosystem(tools)) console.log(line);
      }
      return;
    }

    // --reconcile mode: source-drift check (additive — runs alongside reachability if both given)
    if (reconcile) {
      await runReconcile(process.cwd(), json);
      if (!json) {
        // If only --reconcile was requested (no reachability check), stop here
        if (!args.fix && !args.all) return;
      } else {
        return;
      }
    }

    if (!json) intro("stack doctor");

    // Without --all, doctor checks this directory's stack; with no stack here
    // there is nothing to verify, which must not read as "healthy".
    if (!args.all && !hasConfig(process.cwd())) {
      const message = new ConfigNotFoundError(resolveConfigPath(process.cwd())).message;
      // Inside a project's subdirectory `stack init` would start a second project.
      const root = enclosingProjectRoot(process.cwd());
      const step = root ? enterRootStep(root) : INIT_STEP;
      if (json) {
        process.stdout.write(`${JSON.stringify(errorEnvelope(message, step))}\n`);
        process.exitCode = EXIT_CODES.ERROR;
        return;
      }
      console.log(`  ${formatNextStep(step)}`);
      outroError(message);
      return;
    }

    // This directory's vault read doubles as the install check (one `phantom`
    // spawn, not `--version` then `list`); `--all` reads each project's vault in
    // its own cwd, so it probes once up front.
    const vault = args.all ? undefined : readVault(process.cwd());
    if (!(await (vault ? vault.installed : isPhantomInstalled()))) {
      if (json) {
        process.stdout.write(
          `${JSON.stringify(errorEnvelope("Phantom is not installed. Stack cannot verify secrets without it.", INSTALL_STEP))}\n`,
        );
        process.exitCode = EXIT_CODES.ERROR;
        return;
      }
      console.log(`  ${formatNextStep(INSTALL_STEP)}`);
      outroError("Phantom is not installed. Stack cannot verify secrets without it.");
      return;
    }

    const scope: Array<{ path: string; name: string }> = args.all
      ? (await listProjects()).map((p) => ({ path: p.path, name: p.name }))
      : [{ path: process.cwd(), name: "cwd" }];

    if (scope.length === 0) {
      if (json) {
        process.stdout.write(`${JSON.stringify(reportsEnvelope({ reports: [] }, false))}\n`);
        return;
      }
      console.log(`  ${formatNextStep(reportsEnvelope({ reports: [] }, false).next_step)}`);
      outro(colors.dim("No registered projects yet."));
      return;
    }

    const reports: DoctorReport[] = [];
    let anyFailed = false;
    let fixable = false;
    for (const project of scope) {
      if (!json && args.all) {
        console.log(`\n${colors.bold(project.name)} ${colors.dim(project.path)}`);
      }
      const { report, fixable: projectFixable } = await runDoctor(
        project.path,
        project.name,
        Boolean(args.fix),
        json,
        vault?.names,
      );
      reports.push(report);
      fixable ||= projectFixable;
      if (report.services.some((s) => s.status === "error")) anyFailed = true;
    }

    // Opt-in (STACK_PHANTOM_PREFLIGHT=1 or strict), this project only: Phantom's
    // value-free agent preflight. Verdict and check ids only; off by default.
    const preflight = args.all ? null : runAgentPreflight();
    if (preflight?.refuse) anyFailed = true;
    const preflightJson =
      preflight && (preflight.verdict || preflight.message)
        ? { verdict: preflight.verdict, blocked_by: preflight.blockedBy, refuse: preflight.refuse }
        : undefined;

    const result = reportsEnvelope(
      preflightJson ? { reports, phantom_preflight: preflightJson } : { reports },
      Boolean(preflight?.refuse),
      Boolean(args.all),
      fixable,
    );
    if (json) {
      process.stdout.write(formatJson(result));
      process.exitCode = anyFailed ? EXIT_CODES.ERROR : EXIT_CODES.OK;
      return;
    }
    if (preflight?.message) {
      console.log(
        `  ${preflight.refuse ? colors.red("✗") : colors.yellow("!")} ${preflight.message}`,
      );
    } else if (preflight?.verdict === "ready") {
      console.log(`  ${colors.green("✓")} phantom preflight: ready`);
    }

    console.log(`  ${formatNextStep(result.next_step)}`);
    if (anyFailed) outroError(failureSummary(reports, Boolean(preflight?.refuse)));
    else if (reports.every((r) => r.services.length === 0))
      // Nothing was checked, which must not read as "healthy".
      outro(colors.yellow("No services to check."));
    else if (result.status === "warn") outro(colors.yellow("Some services still need checking."));
    else outro(colors.green("All services healthy."));
  },
});

/**
 * The closing line of a failed human `stack doctor`. Counts the failures (the
 * red lines above name them) and does not blame services when only the Phantom
 * preflight refused; the "Next step" line just above names the command to run.
 */
function failureSummary(reports: DoctorReport[], preflightRefused: boolean): string {
  const checks = reports.flatMap((r) => r.services);
  // An unreadable config is a failed check, not a failed service.
  const all = checks.filter((s) => s.name !== CONFIG_CHECK);
  const unreadable = checks.length - all.length;
  const failed = all.filter((s) => s.status === "error").length;
  const parts: string[] = [];
  if (unreadable > 0)
    parts.push(
      unreadable === 1
        ? "the project config could not be read"
        : `${unreadable} project configs could not be read`,
    );
  if (failed > 0)
    parts.push(`${failed} of ${all.length} ${all.length === 1 ? "service" : "services"} failed`);
  if (preflightRefused) parts.push("the Phantom preflight refused this project");
  return `${parts.join(", and ")}; see the red lines above.`.replace(/^./, (c) => c.toUpperCase());
}

async function runReconcile(cwd: string, json: boolean): Promise<void> {
  let configured: string[];
  // Service name -> provider. A service can be named differently from its
  // provider (`[services.db]` with `provider = "supabase"`), and source
  // detection speaks in providers.
  const providerOf = new Map<string, string>();
  try {
    const services = (await readConfig(cwd)).services;
    configured = Object.keys(services);
    for (const name of configured) providerOf.set(name, services[name].provider);
  } catch (err) {
    // A missing config legitimately means nothing is configured; a config
    // that exists but cannot be read is an error — reporting "No drift" on
    // it would be a lie.
    if (err instanceof ConfigNotFoundError) {
      configured = [];
    } else {
      const message = explainUnexpected(err);
      if (json) {
        process.stdout.write(formatJson(errorEnvelope(message)));
      } else {
        console.log(`  ${colors.red("✗")} ${message}`);
      }
      process.exitCode = EXIT_CODES.ERROR;
      return;
    }
  }

  const detections = await scanSource(cwd);
  const detected = detections.map((d) => d.provider);

  const detectedSet = new Set(detected);
  const configuredProviders = new Set(providerOf.values());

  const orphans = configured.filter((name) => !detectedSet.has(providerOf.get(name) ?? name));
  const untracked = detected.filter((name) => !configuredProviders.has(name));

  const report: ReconcileReport = { configured, detected, orphans, untracked };

  if (json) {
    process.stdout.write(formatJson(reconcileEnvelope(report)));
    // --json: exit 0 always, let tooling handle structured output
    return;
  }

  // Human-readable output
  console.log();
  console.log(
    `  ${colors.bold("●")} ${configured.length} service${configured.length !== 1 ? "s" : ""} configured · ${detected.length} detected in source`,
  );
  console.log();

  if (orphans.length === 0 && untracked.length === 0) {
    console.log(`  ${colors.green("✓")} No drift — configured services match source.`);
    console.log();
    return;
  }

  for (const name of orphans) {
    console.log(
      `  ${colors.yellow("⚠")} 1 orphan: ${colors.bold(name)} ${colors.dim(`(no longer imported — run \`stack remove ${name}\`)`)}`,
    );
  }
  if (orphans.length > 1) {
    console.log(
      `  ${colors.dim(`  → or run \`stack remove --allOrphans\` to remove all ${orphans.length} at once`)}`,
    );
  }

  for (const name of untracked) {
    // Find the signal (file where it was detected)
    const detection = detections.find((d) => d.provider === name);
    const signal = detection?.signals[0] ?? "source";
    console.log(
      `  ${colors.cyan("○")} 1 untracked: ${colors.bold(name)} ${colors.dim(`(found in ${signal} — run \`stack add ${name}\`)`)}`,
    );
  }

  console.log();

  const hasIssues = orphans.length > 0 || untracked.length > 0;
  if (hasIssues) {
    process.exitCode = EXIT_CODES.DOCTOR_ISSUES;
  }
}

async function runDoctor(
  cwd: string,
  projectName: string,
  fix: boolean,
  json: boolean,
  vaultNames?: Promise<string[]>,
): Promise<{ report: DoctorReport; fixable: boolean }> {
  const report: DoctorReport = { project: projectName, path: cwd, services: [] };
  let config: Awaited<ReturnType<typeof readConfig>>;
  try {
    config = await readConfig(cwd);
  } catch (err) {
    // A config that exists but cannot be read is a failing check, not an
    // empty stack — "(no .stack.toml)" would send the user hunting for a
    // file that is already there.
    if (!(err instanceof ConfigNotFoundError)) {
      const detail = explainUnexpected(err);
      report.services.push({ name: CONFIG_CHECK, status: "error", detail });
      if (!json) console.log(`  ${colors.red("●")} ${CONFIG_CHECK}: ${detail}`);
      return { report, fixable: false };
    }
    if (!json) console.log(colors.dim("  (no .stack.toml)"));
    return { report, fixable: false };
  }
  const services = Object.entries(config.services);
  if (services.length === 0) {
    if (!json) console.log(colors.dim("  (no services configured)"));
    return { report, fixable: false };
  }

  const ctx: ProviderContext = {
    cwd,
    interactive: !json && process.stdout.isTTY === true,
    log: json ? () => {} : logEvent,
  };

  // Names only. Unknown inventory (older Phantom, uninitialized project)
  // leaves every verdict to the provider's own healthcheck.
  const inventory = await (vaultNames ?? listSecrets(cwd))
    .then((names) => new Set(names))
    .catch(() => undefined);

  // Healthchecks are independent network calls, so run them together: wall
  // time is the slowest service, not the sum. Results print in config order.
  const spinner = json ? undefined : prompts.spinner();
  spinner?.start(
    `Checking ${services.length === 1 ? services[0][0] : `${services.length} services`}…`,
  );
  const checks = await runDoctorChecks(config.services, ctx, inventory);
  spinner?.stop(
    colors.dim(`Checked ${services.length} service${services.length === 1 ? "" : "s"}`),
  );

  const failingNames: string[] = [];
  for (const check of checks) {
    const { name } = check;
    report.services.push(check);
    if (check.status === "error") failingNames.push(name);
    if (json) continue;
    if (check.status === "ok") {
      console.log(
        `  ${colors.green("●")} ${name}${check.latencyMs ? colors.dim(` (${check.latencyMs}ms)`) : ""}`,
      );
    } else if (check.status === "warn") {
      console.log(`  ${colors.yellow("●")} ${name}: ${check.detail}`);
    } else if (check.status === "unchecked") {
      console.log(colors.dim(`  ${name}: ${check.detail ?? "no healthcheck implemented"}`));
    } else {
      console.log(`  ${colors.red("●")} ${name}: ${check.detail}`);
    }
  }

  // `--fix` re-runs setup against the recorded resource; without one there is
  // nothing for it to re-wire.
  const fixable = failingNames.some((name) => config.services[name].resource_id);
  if (fix && failingNames.length > 0 && json) {
    // stdout stays pure JSON; say on stderr why nothing was remediated.
    process.stderr.write(
      `${colors.yellow("[stack doctor] --fix does not run with --json, so nothing was remediated. Re-run `stack doctor --fix` without --json.")}\n`,
    );
  }
  if (fix && failingNames.length > 0 && !json) {
    console.log();
    prompts.log.info(colors.bold("  Attempting remediation…"));
    // Phantom never replaces a stored secret, and re-running setup writes the
    // service's secrets again, so a service whose secrets are still stored
    // cannot be re-wired until they are removed.
    let vaultNames: Set<string>;
    try {
      vaultNames = new Set(await listSecrets(cwd));
    } catch {
      console.log(
        colors.yellow(
          "  Phantom inventory is unavailable; remediation skipped. Run `phantom list` in your terminal to see why, then `stack doctor --fix` again.",
        ),
      );
      return { report, fixable: false };
    }
    for (const name of failingNames) {
      const entry = config.services[name];
      const stored = entry.secrets.filter((secret) => vaultNames.has(secret));
      if (stored.length > 0) {
        console.log(
          `  ${colors.dim("·")} ${name}: skipped — still stored in Phantom: ${stored.join(", ")}. Run \`phantom remove <NAME>\` for each in a terminal, then \`stack doctor --fix\`.`,
        );
        continue;
      }
      if (!entry.resource_id) {
        console.log(
          `  ${colors.dim("·")} ${name}: skipped — no resource id is recorded on this machine, so there is nothing to re-wire. Attach the existing resource with \`stack add ${entry.provider} --use <id>\`, or run \`stack remove ${name}\` then \`stack add ${entry.provider}\` to create a new one.`,
        );
        continue;
      }
      // Confirm before re-running, because `addService` may trigger a browser
      // OAuth flow or provision new upstream resources. Doing that silently
      // during a routine `doctor --fix` surprises users.
      const confirmed = process.stdout.isTTY
        ? await prompts.confirm({
            message: `Re-run setup for ${name}? (may open browser / create new resource)`,
            initialValue: true,
          })
        : true;
      if (!confirmed || prompts.isCancel(confirmed)) {
        console.log(`  ${colors.dim("·")} ${name}: skipped`);
        continue;
      }
      const spinner = prompts.spinner();
      spinner.start(`  Re-running ${name}…`);
      try {
        await addService({
          providerName: entry.provider,
          serviceName: name,
          cwd,
          existingResourceId: entry.resource_id,
          interactive: process.stdout.isTTY === true,
          ...spinnerBridge(spinner, `  Re-running ${name}…`),
        });
        spinner.stop(`  ${colors.green("●")} ${name} re-wired.`);
      } catch (err) {
        spinner.stop(`  ${colors.red("●")} ${name}: ${explainUnexpected(err)}`);
      }
    }
    // Remediation ran; pointing at `--fix` again would loop.
    return { report, fixable: false };
  }

  return { report, fixable };
}

/** Every service's verdict, checked together and returned in config order. */
export function runDoctorChecks(
  services: Record<string, ServiceEntry>,
  ctx: ProviderContext,
  inventory: Set<string> | undefined,
): Promise<ServiceCheck[]> {
  return Promise.all(
    Object.entries(services).map(([name, entry]) => checkService(name, entry, ctx, inventory)),
  );
}

/**
 * One service's doctor verdict. `inventory` is the set of names in the
 * Phantom vault, or undefined when it could not be read.
 */
export async function checkService(
  name: string,
  entry: ServiceEntry,
  ctx: ProviderContext,
  inventory: Set<string> | undefined,
): Promise<ServiceCheck> {
  try {
    // The entry names its provider; a service can be called something else
    // (`[services.web]` with `provider = "vercel"`).
    const provider = await getProvider(entry.provider, name);
    const healthcheck = provider.healthcheck?.bind(provider);
    if (!healthcheck) {
      return { name, status: "unchecked", detail: "no healthcheck implemented" };
    }
    const { value: status, refused } = await collectRevealRefusals(() => healthcheck(ctx, entry));
    if (status.kind === "ok") return { name, status: "ok", latencyMs: status.latencyMs };
    if (status.kind === "warn") return { name, status: "warn", detail: status.detail };
    // The provider could not read a token Phantom holds: unverified, not broken.
    if (inventory && refused.length > 0 && refused.every((secret) => inventory.has(secret))) {
      return { name, status: "unchecked", detail: `${refused.join(", ")} ${UNREADABLE_DETAIL}` };
    }
    return { name, status: "error", detail: status.detail };
  } catch (err) {
    return { name, status: "error", detail: explainUnexpected(err) };
  }
}
