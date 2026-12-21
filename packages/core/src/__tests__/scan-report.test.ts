import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildScanReport } from "../detect-source.ts";

/**
 * `buildScanReport` is the read-only half of `stack scan --json` and the MCP
 * `stack_scan` tool. These pin its refusals and its confidence floor in
 * process, where the CLI subprocess tests cannot be measured.
 */
describe("buildScanReport", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "stack-scan-report-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const manifest = (deps: Record<string, string>) =>
    writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: deps }));

  test("an unknown confidence is refused with the accepted values, before the path is read", async () => {
    const r = await buildScanReport("does-not-exist", { cwd: dir, confidence: "extreme" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.problem).toContain('Unknown confidence "extreme"');
      expect(r.problem).toContain("low, medium, high");
    }
  });

  test("confidence is case- and whitespace-insensitive", async () => {
    manifest({ "@supabase/supabase-js": "^2" });
    const r = await buildScanReport(".", { cwd: dir, confidence: "  HIGH " });
    expect(r.ok).toBe(true);
  });

  test("a missing path and a file path get different, actionable refusals", async () => {
    const missing = await buildScanReport("nope", { cwd: dir });
    expect(missing).toMatchObject({ ok: false });
    if (!missing.ok) expect(missing.problem).toContain('Path "nope" does not exist');
    writeFileSync(join(dir, "afile"), "x");
    const file = await buildScanReport("afile", { cwd: dir });
    expect(file).toMatchObject({ ok: false });
    if (!file.ok) expect(file.problem).toContain("is a file, not a directory");
  });

  test("a malformed package.json is a refusal, not a partial report", async () => {
    writeFileSync(join(dir, "package.json"), "{ not json");
    const r = await buildScanReport(".", { cwd: dir });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toContain("Invalid JSON in dependency manifest");
  });

  test("an unreadable package.json is a refusal that names the file", async () => {
    // A directory where the manifest should be reads as EISDIR on every platform.
    mkdirSync(join(dir, "package.json"));
    const r = await buildScanReport(".", { cwd: dir });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toContain("package.json");
  });

  test("a project without any manifest scans cleanly to no hits", async () => {
    expect(await buildScanReport(".", { cwd: dir })).toEqual({ ok: true, hits: [] });
  });

  test("hits carry provider, confidence and sources, and the floor filters them", async () => {
    manifest({ "@supabase/supabase-js": "^2" });
    const low = await buildScanReport(".", { cwd: dir, confidence: "low" });
    expect(low.ok).toBe(true);
    if (!low.ok) return;
    const hit = low.hits.find((h) => h.provider === "supabase");
    expect(hit).toBeDefined();
    expect(hit?.sources.length).toBeGreaterThan(0);
    const high = await buildScanReport(".", { cwd: dir, confidence: "high" });
    const order = { low: 0, medium: 1, high: 2 };
    if (high.ok) for (const h of high.hits) expect(order[h.confidence]).toBe(2);
    // An explicit flag beats defaultMinimum.
    const explicit = await buildScanReport(".", {
      cwd: dir,
      confidence: "low",
      defaultMinimum: "high",
    });
    expect(explicit).toEqual(low);
  });
});
