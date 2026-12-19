import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { isEnoent } from "@ashlr/stack-core/errors";
import { isRecord } from "@ashlr/stack-core/fleet/is-record";
import { nonNegInt } from "@ashlr/stack-core/fleet/non-neg-int";
import { defineCommand } from "citty";
import { type FleetRow, fleetRunsPath, readFleetJson, readFleetJsonl } from "../lib/fleet-jsonl.ts";

/** HOLD contents are never read; only public lane status fields are emitted. */
export async function collectFleetLanes(directory: string) {
  const [slots, queue, jobs, hold] = await Promise.all([
    readFleetJson(join(directory, "slots.json"), { object: true }),
    readFleetJsonl(join(directory, "queue.jsonl"), { allowArray: true }),
    readFleetJsonl(join(directory, "jobs.jsonl"), { allowArray: true }),
    lstat(join(directory, "HOLD")).then(
      () => true,
      (error: unknown) => (isEnoent(error) ? false : null),
    ),
  ]);
  const latest = new Map<string, FleetRow>();
  for (const row of [...queue.rows, ...jobs.rows]) {
    const id = row.id ?? row.job_id;
    if (typeof id === "string") latest.set(id, { ...latest.get(id), ...row });
  }
  const known = queue.status === "ok" && jobs.status === "ok";
  const lanes = Object.entries(isRecord(slots.data) ? slots.data : {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lane, value]) => {
      const slot = isRecord(value) ? value : {};
      const target = nonNegInt(slot.target);
      const ceiling = slot.ceiling === undefined ? target : nonNegInt(slot.ceiling);
      const running = known
        ? [...latest.values()].filter((r) => r.pool === lane && r.status === "running").length
        : null;
      const queued = known
        ? [...latest.values()].filter((r) => r.pool === lane && r.status === "queued").length
        : null;
      const idleReason =
        hold === true
          ? "HOLD file"
          : slot.held === true
            ? "held flag"
            : hold === null ||
                target === null ||
                ceiling === null ||
                running === null ||
                queued === null
              ? "unknown"
              : running >= Math.min(target, ceiling)
                ? "ceiling"
                : queued === 0
                  ? "no queued work"
                  : null;
      return { lane, target, running, queued, idleReason };
    });
  return {
    schemaVersion: 1,
    sources: { slots: slots.status, queue: queue.status, jobs: jobs.status },
    lanes,
  };
}

export const fleetLanesCommand = defineCommand({
  meta: {
    name: "fleet-lanes",
    description: "Report lane targets, running and queued work, and dispatch idle reasons.",
  },
  args: {
    json: {
      type: "boolean",
      description: "Emit schemaVersion 1 JSON; null idleReason means ready to dispatch.",
    },
    queue: { type: "string", description: "Fleet state directory (default: ~/.ashlr-runs/queue)." },
  },
  async run({ args }) {
    const report = await collectFleetLanes(args.queue ?? fleetRunsPath("queue"));
    if (args.json) console.log(JSON.stringify(report));
    else {
      console.log(
        `Sources: slots=${report.sources.slots}, queue=${report.sources.queue}, jobs=${report.sources.jobs}`,
      );
      for (const r of report.lanes)
        console.log(
          `${r.lane}: target=${r.target ?? "unknown"} running=${r.running ?? "unknown"} queued=${r.queued ?? "unknown"}; ${r.idleReason ?? "ready to dispatch"}`,
        );
    }
  },
});
