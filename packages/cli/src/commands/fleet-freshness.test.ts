import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectFleetFreshness } from "./fleet-freshness.ts";

let runs: string;
const now = new Date(2026, 11, 21, 12, 0, 0).getTime();
const event = (job: string, seconds: number, type = "enqueue") => ({
  event: type,
  job,
  ts: new Date(now - seconds * 1000).toISOString(),
});
const ready = (id: string, lane: string) => `${id}\tashlr-stack\t${lane}\twork\tprompt.md\n`;
const write = (path: string, text: string) => writeFile(join(runs, path), text);
const metrics = (...rows: unknown[]) =>
  write("metrics/jobs.jsonl", rows.map((row) => JSON.stringify(row)).join("\n"));

beforeEach(async () => {
  runs = await mkdtemp(join(tmpdir(), "fleet-freshness-"));
  await Promise.all(["queue", "metrics", "supervisor"].map((dir) => mkdir(join(runs, dir))));
});
afterEach(async () => rm(runs, { recursive: true, force: true }));

test("fresh and stale ages use event timestamps and current lane membership", async () => {
  await write(
    "supervisor/status-main-guardian.md",
    "# Main guardian status (2026-12-21 11:30:00 ET)\n",
  );
  await write("queue/slots.json", '{"fresh":{},"stale":{},"empty":{},"hard_cap":12}');
  await write(
    "queue/ready.tsv",
    [
      "id\trepo\tlane\ttier\tprompt\n",
      ready("a", "fresh"),
      ready("b", "stale"),
      ready("c", "stale"),
      ready("parked", "PARKED-DEP.fresh"),
    ].join(""),
  );
  await metrics(
    event("b", 21601),
    event("c", 200),
    event("finished", 20, "finish"),
    event("a", 300),
    event("parked", 50000),
  );
  const report = await collectFleetFreshness(runs, now);
  expect(report.guardian).toMatchObject({ state: "fresh", ageSeconds: 1800 });
  expect(report.lastJobEvent).toMatchObject({ state: "fresh", ageSeconds: 20 });
  expect(report.lanes).toEqual([
    { lane: "empty", queued: 0, unknownAgeCount: 0, oldest: null },
    {
      lane: "fresh",
      queued: 1,
      unknownAgeCount: 0,
      oldest: expect.objectContaining({ state: "fresh", ageSeconds: 300 }),
    },
    {
      lane: "stale",
      queued: 2,
      unknownAgeCount: 0,
      oldest: expect.objectContaining({ state: "stale", ageSeconds: 21601 }),
    },
  ]);
  await write(
    "supervisor/status-main-guardian.md",
    "# Main guardian status (2026-12-21 11:00:00 ET)",
  );
  await metrics(event("a", 1801));
  const stale = await collectFleetFreshness(runs, now);
  expect(stale.guardian).toMatchObject({ state: "stale", ageSeconds: 3600 });
  expect(stale.lastJobEvent).toMatchObject({ state: "stale", ageSeconds: 1801 });
});

test("missing sources and absent enqueue evidence are explicit", async () => {
  await write("queue/slots.json", '{"worker":{}}');
  const missing = await collectFleetFreshness(runs, now);
  expect(missing.sources).toEqual({
    guardian: "missing",
    metrics: "missing",
    ready: "missing",
    slots: "ok",
  });
  expect(missing.guardian).toMatchObject({ state: "unknown", ageSeconds: null, reason: "missing" });
  expect(missing.lastJobEvent.state).toBe("unknown");
  expect(missing.lanes[0]).toMatchObject({ queued: null, oldest: { state: "unknown" } });
  await write(
    "queue/ready.tsv",
    ready("a", "worker") + ready("b", "worker") + ready("c", "worker"),
  );
  await metrics(event("a", 100), event("c", 500), event("c", 200, "launch"));
  const partial = await collectFleetFreshness(runs, now);
  expect(partial.lanes[0]).toMatchObject({
    queued: 3,
    unknownAgeCount: 2,
    oldest: { state: "unknown", ageSeconds: null },
  });
});

test("future and malformed timestamps and corrupt queue inputs cannot look fresh or empty", async () => {
  await write(
    "supervisor/status-main-guardian.md",
    "# Main guardian status (2026-12-21 12:00:01 ET)",
  );
  await write("queue/slots.json", '{"worker":{}}');
  await write("queue/ready.tsv", `${ready("a", "worker")}broken\n`);
  await metrics(event("a", -1));
  const future = await collectFleetFreshness(runs, now);
  expect(future.guardian).toMatchObject({ state: "unknown", reason: "future status timestamp" });
  expect(future.lastJobEvent.state).toBe("unknown");
  expect(future.sources).toMatchObject({ metrics: "invalid", ready: "invalid" });
  expect(future.lanes[0]).toMatchObject({ queued: null, oldest: { state: "unknown" } });
  await write(
    "supervisor/status-main-guardian.md",
    "# Main guardian status (2026-11-31 11:00:00 ET)",
  );
  await write("queue/ready.tsv", ready("a", "worker"));
  await write("metrics/jobs.jsonl", `${JSON.stringify(event("a", 10))}\n{`);
  const corrupt = await collectFleetFreshness(runs, now);
  expect(corrupt.guardian).toMatchObject({ state: "unknown", reason: "invalid status timestamp" });
  expect(corrupt.lastJobEvent.state).toBe("unknown");
  expect(corrupt.lanes[0]).toMatchObject({
    queued: 1,
    unknownAgeCount: 1,
    oldest: { state: "unknown" },
  });
});

test("empty metrics and fleet-wide events do not establish job freshness", async () => {
  await metrics({ event: "concurrency", ts: new Date(now).toISOString() });
  await write("queue/ready.tsv", "");
  await write("queue/slots.json", '{"worker":{}}');
  const report = await collectFleetFreshness(runs, now);
  expect(report.lastJobEvent).toMatchObject({ state: "unknown", reason: "no dated job events" });
  expect(report.lanes[0]).toEqual({ lane: "worker", queued: 0, unknownAgeCount: 0, oldest: null });
});

test("registered CLI emits both human and JSON reports from the same fixture", () => {
  const entry = join(import.meta.dir, "../index.ts");
  for (const json of [true, false]) {
    const result = spawnSync(
      process.execPath,
      [entry, "fleet-freshness", "--runs", runs, ...(json ? ["--json"] : [])],
      {
        encoding: "utf8",
        env: {
          HOME: process.env.HOME,
          PATH: process.env.PATH,
          NO_COLOR: "1",
          STACK_NO_UPDATE_CHECK: "1",
          STACK_TELEMETRY: "0",
        },
      },
    );
    expect(result.status).toBe(0);
    if (json)
      expect(JSON.parse(result.stdout)).toMatchObject({
        schemaVersion: 1,
        guardian: { state: "unknown" },
        lastJobEvent: { state: "unknown" },
      });
    else {
      expect(result.stdout).toContain("Guardian status: unknown (missing)");
      expect(result.stdout).toContain("Last job event: unknown (missing)");
      expect(result.stdout).toContain("No known lanes.");
    }
  }
});
