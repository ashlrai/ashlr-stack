import { join } from "node:path";
import { isRecord } from "@ashlr/stack-core/fleet/is-record";
import { defineCommand } from "citty";
import {
  type FleetSourceStatus,
  fleetRunsPath,
  fleetTime,
  isFleetId,
  readFleetJson,
  readFleetJsonl,
  readFleetText,
} from "../lib/fleet-jsonl.ts";

const STATUS_LIMIT_SECONDS = 30 * 60;
const QUEUE_LIMIT_SECONDS = 6 * 60 * 60;
const METRICS_BYTES = 32 * 1024 * 1024;

interface Age {
  state: "fresh" | "stale" | "unknown";
  at: string | null;
  ageSeconds: number | null;
  staleAfterSeconds: number;
  reason: string | null;
}

function age(at: number, now: number, limit: number, reason: string): Age {
  const known = Number.isFinite(at) && at <= now;
  const seconds = known ? (now - at) / 1000 : null;
  return {
    state: seconds === null ? "unknown" : seconds > limit ? "stale" : "fresh",
    at: known ? new Date(at).toISOString() : null,
    ageSeconds: seconds,
    staleAfterSeconds: limit,
    reason: known ? null : reason,
  };
}

/** Full wall-clock or offset timestamp; reject date-only and rolled-over dates. */
function timestamp(value: unknown): number {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\d[T ](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?$/.test(
      value,
    )
  )
    return Number.NaN;
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value.slice(0, 10))
    return Number.NaN;
  return fleetTime(value.replace(" ", "T"));
}

/** Current ready jobs are a TSV snapshot; parked rows do not wait for admission. */
function readyJobs(text: string) {
  const jobs = new Map<string, string>();
  let valid = true;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    const fields = line.split("\t");
    const lane = fields[2];
    if (fields[0]?.startsWith("PARKED-") || lane?.startsWith("PARKED-")) continue;
    if (
      (fields[0] === "job" || fields[0] === "id" || fields[0] === "status") &&
      (lane === "lane" || lane === "pool") &&
      fields[3] === "tier"
    )
      continue;
    const statusFirst = fields[0] === "READY";
    const id = fields[statusFirst ? 1 : 0];
    if (
      fields.length < (statusFirst ? 6 : 5) ||
      !isFleetId(id) ||
      !isFleetId(lane) ||
      (jobs.has(id) && jobs.get(id) !== lane)
    ) {
      valid = false;
      continue;
    }
    jobs.set(id, lane);
  }
  return { jobs, valid };
}

export interface FleetFreshnessReport {
  schemaVersion: 1;
  generatedAt: string;
  sources: Record<"guardian" | "metrics" | "ready" | "slots", FleetSourceStatus>;
  guardian: Age;
  lastJobEvent: Age;
  lanes: {
    lane: string;
    queued: number | null;
    unknownAgeCount: number | null;
    oldest: Age | null;
  }[];
}

/** Read-only, bounded projection of the fleet producer's local telemetry. */
export async function collectFleetFreshness(
  runs: string,
  nowMs?: number,
): Promise<FleetFreshnessReport> {
  const [guardian, metrics, ready, slots] = await Promise.all([
    readFleetText(join(runs, "supervisor", "status-main-guardian.md"), {
      maxBytes: 256 * 1024,
      ioStatus: "unavailable",
      requireInitialSize: true,
    }),
    readFleetJsonl(join(runs, "metrics", "jobs.jsonl"), {
      maxBytes: METRICS_BYTES,
      tail: true,
      ioStatus: "unavailable",
      requireInitialSize: true,
    }),
    readFleetText(join(runs, "queue", "ready.tsv"), {
      requireInitialSize: true,
      ioStatus: "unavailable",
    }),
    readFleetJson(join(runs, "queue", "slots.json"), { object: true, ioStatus: "unavailable" }),
  ]);
  const now = nowMs ?? Date.now();
  const heading = guardian.text
    .split(/\r?\n/)
    .find((line) => line.startsWith("# Main guardian status"));
  const stamp =
    /^# Main guardian status \((\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)(?: [A-Za-z]{1,5})?\)\s*$/.exec(
      heading ?? "",
    );
  const statusAt = timestamp(stamp?.[1]);
  const guardianReason =
    guardian.status !== "ok"
      ? guardian.status
      : heading === undefined
        ? "missing status timestamp"
        : statusAt > now
          ? "future status timestamp"
          : "invalid status timestamp";
  const pending = readyJobs(ready.text);
  const sources = {
    guardian: guardian.status,
    metrics: metrics.status,
    ready: pending.valid ? ready.status : ("invalid" as const),
    slots: slots.status,
  };
  const enqueued = new Map<string, number>();
  const launched = new Map<string, number>();
  let lastEvent = Number.NEGATIVE_INFINITY;
  for (const row of metrics.rows) {
    // Fleet-wide events such as concurrency adjustments do not indicate job activity.
    if (
      row.job === undefined &&
      isFleetId(row.event) &&
      !["enqueue", "launch", "batch_claim", "finish"].includes(row.event)
    )
      continue;
    const at = timestamp(row.ts ?? row.timestamp);
    if (!isFleetId(row.job) || !isFleetId(row.event) || !Number.isFinite(at) || at > now) {
      sources.metrics = "invalid";
      continue;
    }
    lastEvent = Math.max(lastEvent, at);
    const times =
      row.event === "enqueue"
        ? enqueued
        : row.event === "launch" || row.event === "batch_claim"
          ? launched
          : null;
    if (times) times.set(row.job, Math.max(times.get(row.job) ?? Number.NEGATIVE_INFINITY, at));
  }
  const lanes = new Map<string, number[]>();
  for (const [lane, slot] of Object.entries(isRecord(slots.data) ? slots.data : {}))
    if (isFleetId(lane) && isRecord(slot)) lanes.set(lane, []);
  for (const [job, lane] of pending.jobs) {
    const at = enqueued.get(job) ?? Number.NaN;
    const times = lanes.get(lane) ?? [];
    times.push(
      sources.metrics === "ok" && (launched.get(job) ?? Number.NEGATIVE_INFINITY) < at
        ? at
        : Number.NaN,
    );
    lanes.set(lane, times);
  }
  return {
    schemaVersion: 1,
    generatedAt: new Date(now).toISOString(),
    sources,
    guardian: age(statusAt, now, STATUS_LIMIT_SECONDS, guardianReason),
    lastJobEvent: age(
      sources.metrics === "ok" ? lastEvent : Number.NaN,
      now,
      STATUS_LIMIT_SECONDS,
      sources.metrics === "ok" ? "no dated job events" : sources.metrics,
    ),
    lanes: [...lanes]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([lane, times]) => {
        if (sources.ready !== "ok")
          return {
            lane,
            queued: null,
            unknownAgeCount: null,
            oldest: age(Number.NaN, now, QUEUE_LIMIT_SECONDS, sources.ready),
          };
        const unknownAgeCount = times.filter((at) => !Number.isFinite(at)).length;
        return {
          lane,
          queued: times.length,
          unknownAgeCount,
          oldest:
            times.length === 0
              ? null
              : age(
                  unknownAgeCount
                    ? Number.NaN
                    : times.reduce((oldest, at) => Math.min(oldest, at), Number.POSITIVE_INFINITY),
                  now,
                  QUEUE_LIMIT_SECONDS,
                  "missing or incomplete enqueue evidence",
                ),
        };
      }),
  };
}

function ageLabel(value: Age): string {
  if (value.ageSeconds === null) return `unknown (${value.reason})`;
  const seconds = Math.floor(value.ageSeconds);
  return `${value.state}, ${seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m`} old`;
}

export const fleetFreshnessCommand = defineCommand({
  meta: {
    name: "fleet-freshness",
    description: "Report guardian status age, last job event age and oldest queued work per lane.",
  },
  args: {
    runs: { type: "string", description: "Fleet runs directory (default: ~/.ashlr-runs)." },
    json: { type: "boolean", description: "Emit schemaVersion 1 JSON." },
  },
  async run({ args }) {
    const report = await collectFleetFreshness(args.runs ?? fleetRunsPath());
    if (args.json) console.log(JSON.stringify(report));
    else {
      console.log(`Guardian status: ${ageLabel(report.guardian)}`);
      console.log(`Last job event: ${ageLabel(report.lastJobEvent)}`);
      console.log(`Queue sources: ready=${report.sources.ready}, slots=${report.sources.slots}`);
      if (!report.lanes.length) console.log("No known lanes.");
      for (const lane of report.lanes)
        console.log(
          `${lane.lane}: ${lane.queued ?? "unknown"} queued; ${lane.oldest ? `oldest: ${ageLabel(lane.oldest)}` : "no waiting work"}; unknown ages: ${lane.unknownAgeCount ?? "unknown"}`,
        );
    }
  },
});
