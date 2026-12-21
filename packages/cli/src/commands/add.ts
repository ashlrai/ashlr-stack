import { spawnSync } from "node:child_process";
import { findProviderRef } from "@ashlr/stack-core/catalog";
import { hasConfig } from "@ashlr/stack-core/config";
import { closestName } from "@ashlr/stack-core/errors";
import { addService } from "@ashlr/stack-core/pipeline";
import { detectPackageManager, installCommand } from "@ashlr/stack-core/pm-detect";
import { getProvider, listProviderNames } from "@ashlr/stack-core/providers";
import { defineCommand } from "citty";
import { noConfigMessage } from "../lib/not-in-stack.ts";
import { requirePhantom } from "../lib/phantom-preflight.ts";
import { colors, intro, outro, outroErrorFrom, prompts, spinnerBridge } from "../ui.ts";

export const addCommand = defineCommand({
  meta: {
    name: "add",
    description: "Provision a service and wire its secrets + MCP entry.",
  },
  args: {
    service: {
      type: "positional",
      required: false,
      description: "Service name (e.g. supabase, neon, vercel). Omit for interactive picker.",
    },
    use: {
      type: "string",
      description: "Attach to an existing resource by id instead of creating a new one.",
    },
    region: {
      type: "string",
      description: "Region hint for providers that need one (e.g. us-east-1).",
    },
    dryRun: {
      type: "boolean",
      default: false,
      description: "Preview what would happen (no network calls, no vault writes, no MCP edits).",
    },
    install: {
      type: "string",
      default: "ask",
      description: "SDK install behaviour after provisioning: ask (default), always, never.",
    },
  },
  async run({ args }) {
    try {
      await runAdd(args);
    } catch (err) {
      outroErrorFrom(err);
    }
  },
});

interface AddArgs {
  service?: unknown;
  use?: unknown;
  region?: unknown;
  dryRun?: boolean;
  install?: unknown;
}

/**
 * The body of `stack add`. Failures throw (the command prints them and exits
 * 1) so `stack apply` and `stack init --template` can keep going after one
 * provider fails, then roll back and report every failure.
 */
export async function runAdd(args: AddArgs): Promise<void> {
  const available = listProviderNames();
  let service = args.service ? String(args.service) : undefined;
  const title = (name: string) => `stack add ${name}${args.dryRun ? colors.dim(" (dry-run)") : ""}`;

  // Usage and provider-name errors come before the project check, so a typo
  // outside a project says the provider is unknown instead of "Run `stack
  // init` first", which would only lead to the same error after init.
  if (!service && !process.stdout.isTTY) {
    intro("stack add");
    throw new Error(
      "No service specified. Usage: stack add <service>. Run `stack providers` to list them.",
    );
  }
  if (service && !available.includes(service)) {
    intro(title(service));
    await printUnknownProvider(service, available);
  }

  if (!hasConfig()) {
    intro(service ? title(service) : "stack add");
    throw new Error(noConfigMessage());
  }

  // Interactive picker when no service argument is provided.
  if (!service) {
    const grouped = await groupProvidersForPicker(available);
    const picked = await prompts.select({
      message: "Which service to add?",
      options: grouped,
    });
    if (prompts.isCancel(picked)) {
      intro("stack add");
      throw new Error("Cancelled. Nothing was changed; run `stack add <service>` to try again.");
    }
    service = String(picked);
  }

  intro(title(service));

  const existingResourceId = args.use === undefined ? undefined : String(args.use);
  if (existingResourceId !== undefined && !existingResourceId.trim()) {
    throw new Error(
      `Pass a resource ID with --use to attach an existing resource, for example \`stack add ${service} --use <resource-id>\`. Drop --use to create a new one.`,
    );
  }
  if (!args.dryRun) {
    await requirePhantom();
  }

  // Dry-run: describe what the flow would do without executing any step.
  if (args.dryRun) {
    const provider = await getProvider(service);
    console.log();
    console.log(
      `  ${colors.bold(provider.displayName)} ${colors.dim(`(${provider.category} · ${provider.authKind})`)}`,
    );
    console.log(
      `    ${colors.dim("1.")} login       ${colors.dim("(prompt for PAT or run OAuth)")}`,
    );
    console.log(
      `    ${colors.dim("2.")} provision   ${existingResourceId ? `attach to existing resource ${colors.dim(existingResourceId)}` : colors.dim("create a new upstream resource")}`,
    );
    console.log(
      `    ${colors.dim("3.")} materialize ${colors.dim("fetch credentials for the resource")}`,
    );
    console.log(
      `    ${colors.dim("4.")} persist     ${colors.dim("write secrets to Phantom + MCP + .stack.toml")}`,
    );
    const dryRef = findProviderRef(service);
    const dryPkgs = dryRef?.sdkPackages ?? [];
    if (dryPkgs.length > 0) {
      console.log(
        `    ${colors.dim("5.")} sdk install ${colors.dim(`install ${dryPkgs.join(", ")} (or skip if --install=never)`)}`,
      );
    } else {
      console.log(
        `    ${colors.dim("5.")} sdk install ${colors.dim("(skipped — no sdk packages for this provider)")}`,
      );
    }
    console.log();
    outro(colors.dim("dry-run complete — nothing written."));
    return;
  }

  const spinner = prompts.spinner();
  try {
    spinner.start(`Wiring ${service}…`);
    const result = await addService({
      providerName: service,
      existingResourceId,
      hints: args.region ? { region: String(args.region) } : undefined,
      interactive: process.stdout.isTTY === true,
      ...spinnerBridge(spinner, `Wiring ${service}…`),
    });
    spinner.stop(
      `${colors.green("●")} ${result.displayName} (${result.resourceId}) · ${result.secretCount} secrets${
        result.mcpWired ? " · mcp wired" : ""
      }`,
    );

    // SDK install prompt.
    const ref = findProviderRef(service);
    const sdkPkgs = ref?.sdkPackages ?? [];
    if (sdkPkgs.length > 0) {
      await handleSdkInstall(sdkPkgs, args.install ? String(args.install) : "ask", false);
    }

    // Nudge: remind the user to refresh .env.example.
    console.log(
      `  ${colors.dim("Run")} ${colors.bold("stack env export --example")} ${colors.dim("to refresh .env.example")}`,
    );

    outro(`${colors.green("✓")} ${service} is live.`);
  } catch (err) {
    spinner.stop(colors.red("Failed."));
    throw err;
  }
}

/**
 * Throw for an unknown provider. A near typo (`supabse`) gets the one command
 * to run and nothing else: the 15-line catalog above it buried that line.
 * Otherwise print the catalog grouped by category first.
 */
async function printUnknownProvider(service: string, available: string[]): Promise<never> {
  const near = closestName(service, available);
  if (near) throw new Error(`Unknown provider "${service}". Did you mean \`stack add ${near}\`?`);
  // Group the catalog by category so the suggestion doesn't wrap into an
  // unreadable one-line comma list on narrow terminals.
  const byCat: Record<string, string[]> = {};
  for (const name of available) {
    try {
      const p = await getProvider(name);
      if (!byCat[p.category]) byCat[p.category] = [];
      byCat[p.category].push(p.name);
    } catch {
      /* skip */
    }
  }
  const lines = Object.entries(byCat)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cat, names]) => `  ${colors.bold(cat.padEnd(10))} ${names.sort().join("  ")}`);
  console.log();
  console.log(colors.dim("  Available providers:"));
  for (const line of lines) console.log(line);
  console.log();
  throw new Error(
    `Unknown provider "${service}". Pick a name from the list above and run \`stack add <provider>\`, for example \`stack add supabase\`.`,
  );
}

async function handleSdkInstall(pkgs: string[], mode: string, dryRun: boolean): Promise<void> {
  const pm = await detectPackageManager(process.cwd());
  const argv = installCommand(pm, pkgs);
  const cmdStr = argv.join(" ");

  const effectiveMode = !process.stdout.isTTY && mode === "ask" ? "never" : mode;

  if (effectiveMode === "never") {
    console.log();
    console.log(`  ${colors.dim("Next:")} run ${colors.bold(cmdStr)} to install the SDK.`);
    return;
  }

  if (effectiveMode === "ask") {
    console.log();
    const confirmed = await prompts.confirm({
      message: `Install SDK packages? ${colors.dim(pkgs.join(", "))}`,
      initialValue: true,
    });
    if (prompts.isCancel(confirmed) || !confirmed) {
      console.log(`  ${colors.dim("Skipped. Run:")} ${colors.bold(cmdStr)}`);
      return;
    }
  }

  // "always" or confirmed "ask" — run the install.
  if (dryRun) {
    console.log();
    console.log(`  ${colors.dim("[dry-run] would run:")} ${colors.bold(cmdStr)}`);
    return;
  }

  console.log();
  console.log(`  ${colors.dim("Running:")} ${colors.bold(cmdStr)}`);
  const result = spawnSync(argv[0], argv.slice(1), { stdio: "inherit" });
  if (result.status !== 0) {
    console.log(
      `  ${colors.yellow("Warning:")} install exited with code ${result.status}. Run ${colors.bold(cmdStr)} manually.`,
    );
  }
}

async function groupProvidersForPicker(names: string[]) {
  const out: Array<{ label: string; value: string; hint?: string }> = [];
  for (const name of names) {
    try {
      const p = await getProvider(name);
      out.push({
        value: p.name,
        label: `${p.displayName} ${colors.dim(`· ${p.category}`)}`,
        hint: p.authKind,
      });
    } catch {
      /* skip */
    }
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}
