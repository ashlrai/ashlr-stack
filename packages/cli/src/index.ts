// No shebang on purpose: Bun 1.3's bundler emits a second copy of modules the
// entry imports when the entry starts with `#!` (about 54 KB of dist/index.js,
// parsed on every run). Run from source with `bun run src/index.ts`; the build
// script gives dist/index.js its node shebang. See src/__tests__/bundle.test.ts.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { stackConfigDir } from "@ashlr/stack-core/paths";
import type { CommandDef } from "citty";
import { EXIT_CODES } from "./exit-codes.ts";
import { type AnyCommand, lazyCommand, prefetchLazyCommand } from "./lib/lazy-command.ts";
import { stackOptionArgs } from "./lib/option-args.ts";
// Static only: the fast paths below need writeAllSync before citty loads, so
// sync-stdout is on the startup path anyway. An `await import()` of it too
// made it a split entry point and a shared-chunk member at once, which Bun
// 1.2.0 (the oldest supported) built into a chunk exporting writeAllSync
// twice, a SyntaxError that stopped every command.
import { installSynchronousStdio, writeAllSync } from "./lib/sync-stdout.ts";

// Single source of truth for the CLI version. citty wires this into `--help`
// and we also use it for `stack --version` (citty ships a standalone flag when
// `version` is on the meta object — but older citty needs a fallback, below).
const VERSION = "0.3.21";

const rawArgs = process.argv.slice(2);

/**
 * Write all of `text` to fd 1 before returning. `writeSync` goes straight to
 * the file descriptor — nothing is queued for `process.exit` to drop, and the
 * fast paths below never touch `process.stdout` (about 10 ms of stream
 * construction under Bun on the first access).
 */
function writeStdoutSync(text: string): void {
  writeAllSync(1, Buffer.from(text));
}

// `stack --version` is the most common bare invocation — scripts, MCP
// clients and doctor probes parse it. It and the companion handshake answer
// before citty, the stdio patch and the command table below evaluate. The
// root `run` contract is the bare version string on exactly this argv.
if (rawArgs.length === 1 && rawArgs[0] === "--version") {
  writeStdoutSync(`${VERSION}\n`);
  process.exit(EXIT_CODES.OK);
}
// The companion handshake answers before the dispatcher, update check and
// telemetry too: it must stay local and fast (docs/ashlr-handshake.md).
const prePassthrough = stackOptionArgs(rawArgs);
if (
  !prePassthrough.includes("--help") &&
  !prePassthrough.includes("-h") &&
  (prePassthrough.includes("--ashlr-handshake") || prePassthrough.includes("--ashlrHandshake"))
) {
  const { buildHandshake } = await import("./lib/handshake.ts");
  writeStdoutSync(`${JSON.stringify(buildHandshake(VERSION))}\n`);
  process.exit(EXIT_CODES.OK);
}

// The dispatched path. citty, the stdio patch and run-cli evaluate now —
// after the machine-facing fast paths have returned. run-cli is needed on
// every dispatch, so its fetch starts before citty resolves rather than
// after the command table (~20 ms of serial module loading under Node).
const runCliModule = import("./lib/run-cli.ts");
const cittyModule = import("./lib/entry-citty.ts");

// The command table is plain data — the lazyCommand stubs need nothing
// from citty — so building it here lets the argv-named command's module
// fetch overlap the citty/run-cli imports instead of queueing behind them.
const mainDef: CommandDef = {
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
    // citty calls the root after a subcommand runs. Its stdout belongs to the
    // subcommand, including when a wrapped executable received --version.
    if (rawArgs[0] && !rawArgs[0].startsWith("-")) return;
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
    console.log(`\n  ▲ stack ${VERSION}`);
    console.log("  The control plane for your entire dev stack.");
    console.log("  Run `stack --help` for the full command list.\n");
  },
  // Each entry is a lazyCommand stub: its meta is static so `stack --help`
  // and the unknown-command alias scan resolve every entry without importing
  // a single command module; the command's own module loads on dispatch or on
  // `stack <command> --help`. The name/description here must equal the
  // command's own meta — __tests__/lazy-command.test.ts enforces that.
  subCommands: {
    init: lazyCommand(
      { name: "init", description: "Scaffold a .stack.toml in the current directory." },
      () => import("./commands/init.ts").then((m) => m.initCommand),
    ),
    import: lazyCommand(
      { name: "import", description: "Import an existing .env into Phantom + .stack.toml." },
      () => import("./commands/import.ts").then((m) => m.importCommand),
    ),
    scan: lazyCommand(
      {
        name: "scan",
        description:
          "Detect providers used by this repo (package.json, config files, .env.example).",
      },
      () => import("./commands/scan.ts").then((m) => m.scanCommand),
    ),
    clone: lazyCommand(
      { name: "clone", description: "Clone a GitHub repo and auto-detect its Stack services." },
      () => import("./commands/clone.ts").then((m) => m.cloneCommand),
    ),
    add: lazyCommand(
      { name: "add", description: "Provision a service and wire its secrets + MCP entry." },
      () => import("./commands/add.ts").then((m) => m.addCommand),
    ),
    remove: lazyCommand(
      {
        name: "remove",
        description:
          "Remove local service config and MCP wiring; attempt Phantom secret removal (headless runs may retain secrets).",
      },
      () => import("./commands/remove.ts").then((m) => m.removeCommand),
    ),
    list: lazyCommand(
      { name: "list", description: "List services configured in this stack." },
      () => import("./commands/list.ts").then((m) => m.listCommand),
    ),
    info: lazyCommand(
      { name: "info", description: "Show everything Stack knows about a configured service." },
      () => import("./commands/info.ts").then((m) => m.infoCommand),
    ),
    status: lazyCommand({ name: "status", description: "Show stack health at a glance." }, () =>
      import("./commands/status.ts").then((m) => m.statusCommand),
    ),
    env: lazyCommand(
      { name: "env", description: "Inspect the effective env-var map for this stack." },
      () => import("./commands/env.ts").then((m) => m.envCommand),
    ),
    deps: lazyCommand(
      { name: "deps", description: "Show the service dependency graph for this stack." },
      () => import("./commands/deps.ts").then((m) => m.depsCommand),
    ),
    doctor: lazyCommand(
      {
        name: "doctor",
        description: "Verify every service is reachable and credentials are valid.",
      },
      () => import("./commands/doctor.ts").then((m) => m.doctorCommand),
    ),
    "fleet-lanes": lazyCommand(
      {
        name: "fleet-lanes",
        description: "Report lane targets, running and queued work, and dispatch idle reasons.",
      },
      () => import("./commands/fleet-lanes.ts").then((m) => m.fleetLanesCommand),
    ),
    "fleet-freshness": lazyCommand(
      {
        name: "fleet-freshness",
        description:
          "Report guardian status age, last job event age and oldest queued work per lane.",
      },
      () => import("./commands/fleet-freshness.ts").then((m) => m.fleetFreshnessCommand),
    ),
    "fleet-supply": lazyCommand(
      {
        name: "fleet-supply",
        description:
          "Report hourly launches, observed lane idle minutes, restock errors and UTF-8 queue splits.",
      },
      () => import("./commands/fleet-supply.ts").then((m) => m.fleetSupplyCommand),
    ),
    "fleet-latency": lazyCommand(
      {
        name: "fleet-latency",
        description:
          "Report per-repo median and p90 open-to-merge seconds for PRs merged in the last six hours.",
      },
      () => import("./commands/fleet-latency.ts").then((m) => m.fleetLatencyCommand),
    ),
    "fleet-lag": lazyCommand(
      {
        name: "fleet-lag",
        description:
          "Report per-repo commits since latest tag, tag age and median time for the last 20 merged PRs.",
      },
      () => import("./commands/fleet-lag.ts").then((m) => m.fleetLagCommand),
    ),
    "fleet-waste": lazyCommand(
      {
        name: "fleet-waste",
        description:
          "Report per-lane launches, empty finishes, precheck skips by code and unfinished jobs.",
      },
      () => import("./commands/fleet-waste.ts").then((m) => m.fleetWasteCommand),
    ),
    "fleet-reds": lazyCommand(
      {
        name: "fleet-reds",
        description:
          "List failed jobs and first failing tests in the latest completed schedule/push CI runs.",
      },
      () => import("./commands/fleet-reds.ts").then((m) => m.fleetRedsCommand),
    ),
    "fleet-silent": lazyCommand(
      {
        name: "fleet-silent",
        description:
          "Name silent fleet failures in author, dispatch and job logs (read-only JSON).",
      },
      () => import("./commands/fleet-silent.ts").then((m) => m.fleetSilentCommand),
    ),
    "fleet-collisions": lazyCommand(
      {
        name: "fleet-collisions",
        description:
          "Rank touched files by open conflicting PR count from one repository's gh JSON.",
      },
      () => import("./commands/fleet-collisions.ts").then((m) => m.fleetCollisionsCommand),
    ),
    "fleet-delivery-lag": lazyCommand(
      {
        name: "fleet-delivery-lag",
        description:
          "Report undeployed merged commits and merge wait from a read-only JSON fixture.",
      },
      () => import("./commands/fleet-delivery-lag.ts").then((m) => m.fleetDeliveryLagCommand),
    ),
    "fleet-stuck": lazyCommand(
      {
        name: "fleet-stuck",
        description:
          "List open PRs by merge state, age and auto-merge status with server/ and lockfile path hints.",
      },
      () => import("./commands/fleet-stuck.ts").then((m) => m.fleetStuckCommand),
    ),
    "fleet-slo": lazyCommand(
      {
        name: "fleet-slo",
        description:
          "Compare per-repo six-hour merges, open-to-merge latency and conflicting PRs with fleet SLO targets.",
      },
      () => import("./commands/fleet-slo.ts").then((m) => m.fleetSloCommand),
    ),
    "fleet-act": lazyCommand(
      {
        name: "fleet-act",
        description:
          "Preview fleet requests; --apply appends a v1 audit request for a dispatcher consumer.",
      },
      () => import("./commands/fleet-act.ts").then((m) => m.fleetActCommand),
    ),
    "fleet-stream": lazyCommand(
      {
        name: "fleet-stream",
        description: "Translate fleet logs to typed NDJSON or localhost SSE.",
      },
      () => import("./commands/fleet-stream.ts").then((m) => m.fleetStreamCommand),
    ),
    "fleet-graph": lazyCommand(
      {
        name: "fleet-graph",
        description: "Emit schema-versioned fleet pool, job, and repository nodes and edges.",
      },
      () => import("./commands/fleet-graph.ts").then((m) => m.fleetGraphCommand),
    ),
    "worktree-disk": lazyCommand(
      {
        name: "worktree-disk",
        description: "Rank registered worktrees by disk usage (read-only).",
      },
      () => import("./commands/worktree-disk.ts").then((m) => m.worktreeDiskCommand),
    ),
    "fleet-gc": lazyCommand(
      {
        name: "fleet-gc",
        description:
          "Dry-run report classifying fleet worktrees as preserved or collect-candidates (read-only).",
      },
      () => import("./commands/fleet-gc.ts").then((m) => m.fleetGcCommand),
    ),
    "fleet-bets": lazyCommand(
      {
        name: "fleet-bets",
        description:
          "Score leader bets: join queue ledger ids with dispatch state and job outcomes for per-bet status and per-lane merged rate.",
      },
      () => import("./commands/fleet-bets.ts").then((m) => m.fleetBetsCommand),
    ),
    "fleet-match": lazyCommand(
      {
        name: "fleet-match",
        description:
          "Map a job requirement to eligible fleet resources by capability, quota and availability.",
      },
      () => import("./commands/fleet-match.ts").then((m) => m.fleetMatchCommand),
    ),
    "fleet-sheet-status": lazyCommand(
      {
        name: "fleet-sheet-status",
        description:
          "Report per-sheet last successful sync and staleness, or reconcile one failed execution.",
      },
      () => import("./commands/fleet-sheet-status.ts").then((m) => m.fleetSheetStatusCommand),
    ),
    fleet: lazyCommand(
      {
        name: "fleet",
        description: "Show repository CI, open PR counts, and dispatcher lane status.",
      },
      () => import("./commands/fleet.ts").then((m) => m.fleetCommand),
    ),
    exec: lazyCommand(
      { name: "exec", description: "Run a command with Phantom's secret proxy active." },
      () => import("./commands/exec.ts").then((m) => m.execCommand),
    ),
    swap: lazyCommand(
      {
        name: "swap",
        description: "Migrate a project from one provider to an equivalent in the same category.",
      },
      () => import("./commands/swap.ts").then((m) => m.swapCommand),
    ),
    sync: lazyCommand(
      {
        name: "sync",
        description: "Push secrets to a deployment platform (via phantom sync).",
      },
      () => import("./commands/sync.ts").then((m) => m.syncCommand),
    ),
    onboard: lazyCommand(
      {
        name: "onboard",
        description:
          "Detect Codex, Claude Code, Cursor and Gemini CLI and register the Phantom gateway in each (plan by default).",
      },
      () => import("./commands/onboard.ts").then((m) => m.onboardCommand),
    ),
    open: lazyCommand(
      { name: "open", description: "Open a service's dashboard in your browser." },
      () => import("./commands/open.ts").then((m) => m.openCommand),
    ),
    login: lazyCommand(
      {
        name: "login",
        description: "Refresh OAuth / PAT credentials for a specific provider.",
      },
      () => import("./commands/login.ts").then((m) => m.loginCommand),
    ),
    telemetry: lazyCommand(
      {
        name: "telemetry",
        description: "Opt into / out of anonymous usage telemetry. See docs/PRIVACY.md.",
      },
      () => import("./commands/telemetry.ts").then((m) => m.telemetryCommand),
    ),
    templates: lazyCommand(
      { name: "templates", description: "List or apply starter stack templates." },
      () => import("./commands/templates.ts").then((m) => m.templatesCommand),
    ),
    providers: lazyCommand(
      {
        name: "providers",
        description: "List every curated provider Stack can wire up.",
      },
      () => import("./commands/providers.ts").then((m) => m.providersCommand),
    ),
    recommend: lazyCommand(
      {
        name: "recommend",
        description: "Pick the right providers for what you're building (AI-assisted).",
      },
      () => import("./commands/recommend.ts").then((m) => m.recommendCommand),
    ),
    apply: lazyCommand(
      {
        name: "apply",
        description:
          "Apply a saved recipe: provision each provider, check its secrets in Phantom, and add webhook stubs.",
      },
      () => import("./commands/apply.ts").then((m) => m.applyCommand),
    ),
    projects: lazyCommand(
      {
        name: "projects",
        description: "Manage the cross-project registry at ~/.stack/projects.json.",
      },
      () => import("./commands/projects.ts").then((m) => m.projectsCommand),
    ),
    ci: lazyCommand(
      {
        name: "ci",
        description: "CI workflow generation (unavailable; use `stack doctor` instead).",
      },
      () => import("./commands/ci.ts").then((m) => m.ciCommand),
    ),
    completion: lazyCommand(
      {
        name: "completion",
        description: "Emit shell completion for bash, zsh, or fish.",
      },
      () => import("./commands/completion.ts").then((m) => m.completionCommand),
    ),
    upgrade: lazyCommand(
      {
        name: "upgrade",
        description: "Check for a release or safely upgrade an npm global CLI install.",
      },
      () => import("./commands/upgrade.ts").then((m) => m.upgradeCommand),
    ),
  },
};

// argv already names the command: citty dispatches on the first token that
// does not start with "-" (a bare "--" ends that search), so that module's
// fetch can overlap the citty/run-cli imports instead of queueing behind
// them. The root declares no value-taking options, so no token here is a
// flag's value; a name the table does not know prefetches nothing.
for (const token of rawArgs) {
  if (token === "--") break;
  if (token.startsWith("-")) continue;
  prefetchLazyCommand((mainDef.subCommands as Record<string, AnyCommand> | undefined)?.[token]);
  break;
}

const { defineCommand } = await cittyModule;
// Before any output: outroError exits the process, and Bun 1.2 drops queued
// stdout writes on exit unless they were written synchronously.
installSynchronousStdio();
const main = defineCommand(mainDef);

const _startMs = Date.now();
const updateCheck = new AbortController();
// The notice only ever prints on an interactive stderr; off a TTY the
// module (fs cache read, registry fetch) is never loaded.
const updateCheckModule = process.stderr.isTTY ? import("./lib/entry-update-check.ts") : null;
void updateCheckModule?.then((m) => {
  if (!updateCheck.signal.aborted) void m.checkForUpdate(VERSION, undefined, updateCheck.signal);
});
// Kebab-case flags (`--dry-run`) are normalized per resolved command inside
// runCli (bindParentOptionValues), so a wrapped command's argv is never rewritten.
void runCliModule
  .then((m) => m.runCli(main, process.argv.slice(2)))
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
    if (process.env.STACK_TELEMETRY !== "0" && existsSync(join(stackConfigDir(), "config.json"))) {
      void import("./lib/entry-telemetry.ts")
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
