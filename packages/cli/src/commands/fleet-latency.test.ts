import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCTOR_REPOS, type GhRunner } from "../lib/doctor-repos.ts";
import { collectFleetLatency, percentile } from "./fleet-latency.ts";

const now = Date.parse("2026-10-30T12:00:00Z");
const HOUR = 3600_000;
const iso = (t: number) => new Date(t).toISOString();
/** A PR merged `agoMs` before now after `seconds` open. */
const merged = (seconds: number, agoMs = 1000, updatedAgoMs = agoMs) => ({
  created_at: iso(now - agoMs - seconds * 1000),
  merged_at: iso(now - agoMs),
  updated_at: iso(now - updatedAgoMs),
});
const runner =
  (rows: unknown | ((url: string) => unknown)): GhRunner =>
  async (args) =>
    JSON.stringify(typeof rows === "function" ? rows(args[1] ?? "") : rows);

test("percentile interpolates, averages the middle pair and rejects bad input", () => {
  expect(percentile([], 0.5)).toBeNull();
  expect(percentile([7], 0.9)).toBe(7);
  expect(percentile([30, 10, 20, 40], 0.5)).toBe(25);
  expect(percentile([10, 20, 30, 40, 50], 0.9)).toBe(46);
  expect(() => percentile([1], 1.5)).toThrow("Invalid percentile input");
  expect(() => percentile([-1], 0.5)).toThrow("Invalid percentile input");
  expect(() => percentile([Number.NaN], 0.5)).toThrow("Invalid percentile input");
});

test("reports median and p90 open-to-merge seconds for every canonical repo", async () => {
  const report = await collectFleetLatency(runner([merged(10), merged(30), merged(20)]), now);
  expect(report.schemaVersion).toBe(1);
  expect(report.windowEnd).toBe(iso(now));
  expect(report.windowStart).toBe(iso(now - 6 * HOUR));
  expect(report.repos.map((r) => r.repo)).toEqual([...DOCTOR_REPOS]);
  for (const r of report.repos)
    expect(r).toEqual({ repo: r.repo, status: "ok", count: 3, medianSeconds: 20, p90Seconds: 28 });
});

test("skips unmerged PRs and PRs merged outside the six-hour window", async () => {
  const report = await collectFleetLatency(
    runner([
      merged(10),
      { ...merged(99), merged_at: null }, // closed without merging
      merged(500, 7 * HOUR, 1000), // merged before the window, updated since
      { ...merged(5), merged_at: iso(now + HOUR) }, // clock-skewed future merge
    ]),
    now,
  );
  expect(report.repos[0]).toMatchObject({ status: "ok", count: 1, medianSeconds: 10 });
});

test("a repo with no merges in the window is ok with null percentiles", async () => {
  const report = await collectFleetLatency(runner([]), now);
  expect(report.repos[0]).toEqual({
    repo: DOCTOR_REPOS[0],
    status: "ok",
    count: 0,
    medianSeconds: null,
    p90Seconds: null,
  });
});

test("pages past a full page and stops once rows are older than the window", async () => {
  const pages: string[] = [];
  const full = Array.from({ length: 100 }, () => merged(60));
  const report = await collectFleetLatency(async (args) => {
    const url = args[1] ?? "";
    const page = /[?&]page=(\d+)/.exec(url)?.[1];
    if (url.startsWith(`repos/${DOCTOR_REPOS[0]}/`)) pages.push(page ?? "");
    return JSON.stringify(page === "1" ? full : [merged(120), merged(500, 8 * HOUR)]);
  }, now);
  expect(pages).toEqual(["1", "2"]);
  expect(report.repos[0]).toMatchObject({ count: 101, medianSeconds: 60 });
});

test("a failing, malformed or inconsistent response marks only that repo unavailable", async () => {
  const bad = DOCTOR_REPOS[0];
  const cases: Array<() => unknown> = [
    () => ({ not: "an array" }),
    () => [null],
    () => [{ ...merged(5), updated_at: "garbage" }],
    () => [{ ...merged(5), merged_at: "garbage" }],
    () => [{ ...merged(5), created_at: iso(now) }], // opened after it merged
  ];
  for (const rows of cases) {
    const report = await collectFleetLatency(
      runner((url: string) => (url.includes(bad) ? rows() : [merged(10)])),
      now,
    );
    expect(report.repos[0]).toEqual({
      repo: bad,
      status: "unavailable",
      count: null,
      medianSeconds: null,
      p90Seconds: null,
    });
    expect(report.repos.slice(1).every((r) => r.status === "ok")).toBe(true);
  }
  const throwing = await collectFleetLatency(async () => {
    throw new Error("private stderr");
  }, now);
  expect(throwing.repos.every((r) => r.status === "unavailable")).toBe(true);
  expect(JSON.stringify(throwing)).not.toContain("private stderr");
});

// The Locus stand-in is a shell script. Windows PATH lookup will not run it.
test.skipIf(process.platform === "win32")(
  "CLI prints one JSON document or one line per repo, and is in help and completion",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "fleet-latency-"));
    try {
      await writeFile(
        join(home, "locus"),
        `#!/bin/sh\n[ "$1 $2 $3 $4" = "exec -- gh api" ] || exit 2\necho '[]'\n`,
        { mode: 0o755 },
      );
      const cli = async (...args: string[]) => {
        const child = Bun.spawn([process.execPath, "run", "packages/cli/src/index.ts", ...args], {
          env: { HOME: home, PATH: home, STACK_NO_UPDATE_CHECK: "1", STACK_TELEMETRY: "0" },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect(await child.exited).toBe(0);
        expect(stderr).toBe("");
        return stdout;
      };
      const report = JSON.parse(await cli("fleet-latency", "--json"));
      expect(report.schemaVersion).toBe(1);
      expect(report.repos).toHaveLength(DOCTOR_REPOS.length);
      expect(report.repos[0]).toMatchObject({ status: "ok", count: 0, medianSeconds: null });
      const lines = (await cli("fleet-latency")).trim().split("\n");
      expect(lines).toHaveLength(DOCTOR_REPOS.length);
      expect(lines[0]).toBe(`${DOCTOR_REPOS[0]}: ok, n=0, median=unknowns, p90=unknowns`);
      expect(await cli("fleet-latency", "--help")).toContain("--json");
      expect(await cli("--help")).toContain("fleet-latency");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
