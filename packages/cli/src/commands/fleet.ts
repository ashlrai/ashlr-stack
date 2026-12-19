import { join } from "node:path";
import { isRecord, parseJsonRecord } from "@ashlr/stack-core/fleet/is-record";
import { nonNegInt } from "@ashlr/stack-core/fleet/non-neg-int";
import { defineCommand } from "citty";
import {
  type GhRunner,
  checkRepos,
  locusGh,
  warnIfGithubUnavailable,
} from "../lib/doctor-repos.ts";
import { fleetRunsPath, readFleetText } from "../lib/fleet-jsonl.ts";

const unknown = "unknown" as const;
const count = (value: unknown): number | "unknown" => nonNegInt(value) ?? unknown;

/** Project only public status fields; never echo raw files or subprocess errors. */
export function fleetLanes(slotsText: string, log: string) {
  const slots = parseJsonRecord(slotsText) ?? {};
  let running: Record<string, unknown> = {};
  let lastTick: string | "unknown" = unknown;
  // Only the final tick is authoritative, even when it is malformed.
  const tick = log
    .split(/\r?\n/)
    .filter((line) => line.includes("tick run="))
    .at(-1);
  const match = tick?.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) tick run=(\{.*?\}) q=/);
  const parsed = match ? parseJsonRecord(match[2]!) : null;
  if (parsed) {
    running = parsed;
    lastTick = match![1]!;
  }
  return {
    lastTick,
    lanes: [...new Set([...Object.keys(slots), ...Object.keys(running)])].sort().map((lane) => {
      const slot = slots[lane];
      return {
        lane,
        target: count(isRecord(slot) ? slot.target : undefined),
        running: count(running[lane]),
      };
    }),
  };
}

/** The fast budget `checkRepos` runs under; its 5 s AbortSignal is the real deadline. */
const fleetGh = locusGh({ timeoutMs: 5_000, maxBuffer: 1024 * 1024 });

export async function collectFleet(
  queue: string,
  runner: GhRunner = fleetGh,
  logPath = join(queue, "dispatchd.log"),
) {
  const [slots, log, health] = await Promise.all([
    readFleetText(join(queue, "slots.json")).then((source) => source.text),
    readFleetText(logPath, { maxBytes: 65536, tail: true }).then((source) => source.text),
    checkRepos(runner),
  ]);
  return {
    schemaVersion: 1,
    repos: health.repos.map((repo) => ({
      repo: repo.repo,
      defaultBranch: repo.default_branch ?? unknown,
      openPrCount: repo.open_pr_count ?? unknown,
      ci:
        repo.ci_conclusion ??
        (repo.detail === "latest default-branch workflow is pending" ? "pending" : unknown),
    })),
    ...fleetLanes(slots, log),
  };
}

export const fleetCommand = defineCommand({
  meta: {
    name: "fleet",
    description: "Show repository CI, open PR counts, and dispatcher lane status.",
  },
  args: {
    json: { type: "boolean", description: "Emit schemaVersion 1 JSON." },
    log: {
      type: "string",
      description: "Dispatcher log path (default: ~/.ashlr-runs/dispatchd.log).",
    },
    queue: {
      type: "string",
      description: "Dispatcher queue directory (default: ~/.ashlr-runs/queue).",
    },
  },
  // Loaded on use, as src/index.ts's command table loads these modules: a
  // module both imported lazily and statically is one Bun 1.2.0 (the oldest
  // supported Bun) bundles into a chunk exporting a name twice.
  subCommands: {
    slo: () => import("./fleet-slo.ts").then((m) => m.fleetSloSubcommand),
    collisions: () => import("./fleet-collisions.ts").then((m) => m.fleetCollisionsSubcommand),
    waste: () => import("./fleet-waste.ts").then((m) => m.fleetWasteSubcommand),
    "sheet-status": () =>
      import("./fleet-sheet-status.ts").then((m) => m.fleetSheetStatusSubcommand),
  },
  // citty also calls this parent `run` after a matched subcommand, so
  // only act when none was given (the env command does the same). Option
  // values arrive joined by bindParentOptionValues (`--queue=/path`).
  async run({ args, rawArgs }) {
    if (rawArgs.some((a) => !a.startsWith("-"))) return;
    const report = await collectFleet(
      args.queue ?? fleetRunsPath("queue"),
      fleetGh,
      args.log ?? fleetRunsPath("dispatchd.log"),
    );
    warnIfGithubUnavailable(
      report.repos.map((repo) => repo.defaultBranch === unknown),
      "locus",
    );
    if (args.json) console.log(JSON.stringify(report));
    else {
      for (const repo of report.repos)
        console.log(`${repo.repo}: CI ${repo.ci}, open PRs ${repo.openPrCount}`);
      console.log(`Dispatcher tick: ${report.lastTick}`);
      for (const lane of report.lanes)
        console.log(`${lane.lane}: ${lane.running} running / ${lane.target} target`);
    }
  },
});
