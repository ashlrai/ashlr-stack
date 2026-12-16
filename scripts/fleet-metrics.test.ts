import { expect, test } from "bun:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fleetMetrics } from "./fleet-metrics.ts";

const start = "2026-01-01T00:00:00Z";
const end = "2026-01-08T00:00:00Z";
test("summarizes a publish cohort and fixed failure signatures without raw values", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fleet-metrics-"));
  try {
    const path = join(dir, "jobs");
    const rows = [
      { event: "outcome", ts: end, url: "https://example/pr/1", state: "MERGED", secret: "PRIVATE_VALUE" },
      { event: "publish", ts: start, lane: "codex", repo: "stack", class: "pr", url: "https://example/pr/1" },
      { event: "publish", ts: start, lane: "codex", repo: "stack", class: "pr", url: "https://example/pr/1" },
      { event: "publish", ts: start, lane: "codex", repo: "stack", class: "pr", url: "https://example/pr/2" },
      { event: "launch", ts: start, lane: "codex", repo: "stack" },
      { event: "finish", ts: end, lane: "codex", repo: "stack", empty: true, error: "PRIVATE_VALUE" },
      { event: "precheck_skip", ts: start, lane: "codex", repo: "stack", code: "PRIVATE_VALUE" },
      { event: "launch", ts: "bad", lane: "codex" },
      { event: "launch", ts: "2025-01-01T00:00:00Z", lane: "codex" },
    ];
    await writeFile(path, rows.map((row) => JSON.stringify(row)).join("\n"));
    const report = await fleetMetrics(path, start, end);
    expect(report.groups).toEqual([{
      lane: "codex", repo: "stack", launches: 1, reaps: 1, publishes: 3, prs: 2, merged: 1, mergeYield: 0.5,
      checks: { pending: 0, skipped: 0, failed: 0, success: 0, unknown: 2 },
    }]);
    expect(report.failureSignatures).toEqual([{ signature: "empty_finish", count: 1 }, { signature: "precheck_skip", count: 1 }]);
    expect(report.invalidTimestamps).toBe(1);
    expect(JSON.stringify(report)).not.toContain("PRIVATE_VALUE");
    expect(JSON.stringify(report)).not.toContain("example");
    await writeFile(path, "bad\n");
    await expect(fleetMetrics(path, start, end)).rejects.toThrow();
    const link = join(dir, "link");
    await symlink(path, link);
    await expect(fleetMetrics(link, start, end)).rejects.toThrow();
    await expect(fleetMetrics(path, end, start)).rejects.toThrow();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("classifies the latest recorded check outcome once for each PR in the publish cohort", async () => {
  const path = join(import.meta.dir, "fixtures", "fleet-check-outcomes.jsonl");
  const report = await fleetMetrics(path, start, end);
  expect(report.groups).toMatchObject([
    {
      lane: "codex", repo: "stack", publishes: 10, prs: 9, merged: 3, mergeYield: 3 / 9,
      checks: { pending: 1, skipped: 1, failed: 2, success: 1, unknown: 4 },
    },
    {
      lane: "devin", repo: "stack", publishes: 1, prs: 1, merged: 1, mergeYield: 1,
      checks: { pending: 0, skipped: 0, failed: 0, success: 1, unknown: 0 },
    },
  ]);
  const earlier = await fleetMetrics(path, start, "2026-01-03T00:00:00Z");
  expect(earlier.groups.find((group) => group.lane === "devin")?.checks).toEqual({
    pending: 0, skipped: 0, failed: 0, success: 1, unknown: 0,
  });
  expect(report.failureSignatures).toEqual([]);
  expect(JSON.stringify(report)).not.toMatch(/example\.test|PRIVATE_VALUE/);
});
