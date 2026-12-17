// No shebang on purpose: Bun 1.3's bundler emits a second copy of modules the
// entry imports when the entry starts with `#!` (about 54 KB of dist/index.js,
// parsed on every run). Run from source with `bun run src/index.ts`; the build
// script gives dist/index.js its node shebang. See src/__tests__/bundle.test.ts.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineCommand } from "citty";
import { EXIT_CODES } from "./exit-codes.ts";
import { buildHandshake } from "./lib/handshake.ts";
import { normalizeKebabFlags } from "./lib/normalize-args.ts";
import { installSynchronousStdio } from "./lib/sync-stdout.ts";

// Single source of truth for the CLI version. citty wires this into `--help`
// and we also use it for `stack --version` (citty ships a standalone flag when
// `version` is on the meta object — but older citty needs a fallback, below).
const VERSION = "0.3.16";

const main = defineCommand({
  meta: {
    name: "stack",
    version: VERSION,
    description:
      "Ashlr Stack — provision, wire, and operate every third-party service in your project.",
  },
  args: {
    version: {
      type: "boolean",
      alias: "v",
      description: "Print the CLI version and exit.",
    },
    json: {
      type: "boolean",
      description: "Emit machine-readable JSON (used with --version).",
    },
    ashlrHandshake: {
      type: "boolean",
      description: "Print the Ashlr companion handshake (JSON) and exit.",
    },
  },
  run({ args, rawArgs }) {
    if (args.version) {
      // citty ≥0.2 leaves the declared `version` arg to us; keep the bare
      // version string for exactly `stack --version` — scripts parse it.
      if (rawArgs.length === 1 && rawArgs[0] === "--version") {
        console.log(VERSION);
        return;
      }
      const platform = `${process.platform}-${process.arch}`;
      const node = process.versions.node ? `v${process.versions.node}` : undefined;
      const bun =
        typeof (globalThis as Record<string, unknown>).Bun !== "undefined"
          ? (globalThis as { Bun?: { version?: string } }).Bun?.version
          : undefined;

      if (process.argv.includes("--json")) {
        const obj: Record<string, string> = { version: VERSION, platform };
        if (bun !== undefined) obj.bun = bun;
        if (node !== undefined) obj.node = node;
        console.log(JSON.stringify(obj));
      } else {
        console.log(`stack ${VERSION}`);
        console.log(`platform: ${platform}`);
        if (bun !== undefined) console.log(`bun: ${bun}`);
        if (node !== undefined) console.log(`node: ${node}`);
      }
      return;
    }
    // citty calls the root `run` even when a subcommand matched. Detect
    // that case by checking process.argv — if the first non-bun arg is a known
    // subcommand, the subcommand already handled the request and we should
    // stay silent (otherwise every `stack <sub>` trails a banner and breaks
    // machine-readable output like `stack recommend --json`).
    const firstArg = process.argv[2];
    if (firstArg && !firstArg.startsWith("-")) return;
    console.log(`\n  ▲ stack ${VERSION}`);
    console.log("  The control plane for your entire dev stack.");
    console.log("  Run `stack --help` for the full command list.\n");
  },
  // Resolve only the selected command. Root version output must not load commands.
  subCommands: {
    init: () => import("./commands/init.ts").then((m) => m.initCommand),
    import: () => import("./commands/import.ts").then((m) => m.importCommand),
    scan: () => import("./commands/scan.ts").then((m) => m.scanCommand),
    clone: () => import("./commands/clone.ts").then((m) => m.cloneCommand),
    add: () => import("./commands/add.ts").then((m) => m.addCommand),
    remove: () => import("./commands/remove.ts").then((m) => m.removeCommand),
    list: () => import("./commands/list.ts").then((m) => m.listCommand),
    info: () => import("./commands/info.ts").then((m) => m.infoCommand),
    status: () => import("./commands/status.ts").then((m) => m.statusCommand),
    env: () => import("./commands/env.ts").then((m) => m.envCommand),
    deps: () => import("./commands/deps.ts").then((m) => m.depsCommand),
    doctor: () => import("./commands/doctor.ts").then((m) => m.doctorCommand),
    "fleet-lanes": () => import("./commands/fleet-lanes.ts").then((m) => m.fleetLanesCommand),
    "fleet-supply": () => import("./commands/fleet-supply.ts").then((m) => m.fleetSupplyCommand),
    "fleet-latency": () => import("./commands/fleet-latency.ts").then((m) => m.fleetLatencyCommand),
    "fleet-lag": () => import("./commands/fleet-lag.ts").then((m) => m.fleetLagCommand),
    "fleet-waste": () => import("./commands/fleet-waste.ts").then((m) => m.fleetWasteCommand),
    "fleet-reds": () => import("./commands/fleet-reds.ts").then((m) => m.fleetRedsCommand),
    "fleet-silent": () => import("./commands/fleet-silent.ts").then((m) => m.fleetSilentCommand),
    "fleet-collisions": () =>
      import("./commands/fleet-collisions.ts").then((m) => m.fleetCollisionsCommand),
    "fleet-delivery-lag": () =>
      import("./commands/fleet-delivery-lag.ts").then((m) => m.fleetDeliveryLagCommand),
    "fleet-stuck": () => import("./commands/fleet-stuck.ts").then((m) => m.fleetStuckCommand),
    "fleet-slo": () => import("./commands/fleet-slo.ts").then((m) => m.fleetSloCommand),
    "fleet-act": () => import("./commands/fleet-act.ts").then((m) => m.fleetActCommand),
    "fleet-stream": () => import("./commands/fleet-stream.ts").then((m) => m.fleetStreamCommand),
    "fleet-graph": () => import("./commands/fleet-graph.ts").then((m) => m.fleetGraphCommand),
    "worktree-disk": () => import("./commands/worktree-disk.ts").then((m) => m.worktreeDiskCommand),
    "fleet-gc": () => import("./commands/fleet-gc.ts").then((m) => m.fleetGcCommand),
    "fleet-bets": () => import("./commands/fleet-bets.ts").then((m) => m.fleetBetsCommand),
    "fleet-match": () => import("./commands/fleet-match.ts").then((m) => m.fleetMatchCommand),
    "fleet-sheet-status": () =>
      import("./commands/fleet-sheet-status.ts").then((m) => m.fleetSheetStatusCommand),
    fleet: () => import("./commands/fleet.ts").then((m) => m.fleetCommand),
    exec: () => import("./commands/exec.ts").then((m) => m.execCommand),
    swap: () => import("./commands/swap.ts").then((m) => m.swapCommand),
    sync: () => import("./commands/sync.ts").then((m) => m.syncCommand),
    onboard: () => import("./commands/onboard.ts").then((m) => m.onboardCommand),
    open: () => import("./commands/open.ts").then((m) => m.openCommand),
    login: () => import("./commands/login.ts").then((m) => m.loginCommand),
    telemetry: () => import("./commands/telemetry.ts").then((m) => m.telemetryCommand),
    templates: () => import("./commands/templates.ts").then((m) => m.templatesCommand),
    providers: () => import("./commands/providers.ts").then((m) => m.providersCommand),
    recommend: () => import("./commands/recommend.ts").then((m) => m.recommendCommand),
    apply: () => import("./commands/apply.ts").then((m) => m.applyCommand),
    projects: () => import("./commands/projects.ts").then((m) => m.projectsCommand),
    ci: () => import("./commands/ci.ts").then((m) => m.ciCommand),
    completion: () => import("./commands/completion.ts").then((m) => m.completionCommand),
    upgrade: () => import("./commands/upgrade.ts").then((m) => m.upgradeCommand),
  },
});

// The companion handshake answers before the update check and telemetry:
// it must stay local and fast (docs/ashlr-handshake.md).
const rawArgs = process.argv.slice(2);

// Before any output: outroError exits the process, and Bun 1.2 drops queued
// stdout writes on exit unless they were written synchronously.
installSynchronousStdio();

// `stack --version` is the most common bare invocation — scripts, MCP
// clients and doctor probes parse it. Answer before the dispatcher,
// update check and handshake machinery run; the root `run` contract is
// the bare version string on exactly this argv.
if (rawArgs.length === 1 && rawArgs[0] === "--version") {
  process.stdout.write(`${VERSION}\n`);
  process.exit(EXIT_CODES.OK);
}
const dashDash = rawArgs.indexOf("--");
const prePassthrough = dashDash === -1 ? rawArgs : rawArgs.slice(0, dashDash);
if (
  !prePassthrough.includes("--help") &&
  !prePassthrough.includes("-h") &&
  (prePassthrough.includes("--ashlr-handshake") || prePassthrough.includes("--ashlrHandshake"))
) {
  process.stdout.write(`${JSON.stringify(buildHandshake(VERSION))}\n`);
  process.exit(EXIT_CODES.OK);
}

const _startMs = Date.now();
const updateCheck = new AbortController();
// The notice only ever prints on an interactive stderr; off a TTY the
// module (fs cache read, registry fetch) is never loaded.
const updateCheckModule = process.stderr.isTTY ? import("./lib/update-check.ts") : null;
void updateCheckModule?.then((m) => {
  if (!updateCheck.signal.aborted) void m.checkForUpdate(VERSION, undefined, updateCheck.signal);
});
// Normalize kebab-case flags (`--dry-run`) to the camelCase keys our commands
// declare (`dryRun`) before citty parses them — see lib/normalize-args.ts.
void import("./lib/run-cli.ts")
  .then((m) => m.runCli(main, normalizeKebabFlags(process.argv.slice(2))))
  .finally(() => {
    // The check overlaps the command; a registry that is still silent once
    // the command is done must not keep the process (and the shell prompt)
    // waiting. unref: a finished check must not hold the exit for the grace.
    void updateCheckModule?.then((m) =>
      setTimeout(() => updateCheck.abort(), m.UPDATE_GRACE_MS).unref(),
    );
    // Telemetry is opt-in and best-effort; keep its module (crypto, config
    // I/O) out of the startup path — it is only needed here at teardown.
    // Without a config file the user cannot have opted in, so emit() is a
    // guaranteed no-op and the import is skipped entirely.
    if (
      process.env.STACK_TELEMETRY !== "0" &&
      existsSync(join(homedir(), ".ashlr", "stack", "config.json"))
    ) {
      void import("@ashlr/stack-core/telemetry")
        .then((m) =>
          m.emit({
            type: "command",
            command: process.argv[2] ?? "unknown",
            exitCode: typeof process.exitCode === "number" ? process.exitCode : EXIT_CODES.OK,
            durationMs: Date.now() - _startMs,
            stackVersion: VERSION,
          }),
        )
        // Telemetry is best-effort: a failed import or emit must not turn the
        // teardown into an unhandled rejection (a stack trace) on stderr.
        .catch(() => {});
    }
  });
