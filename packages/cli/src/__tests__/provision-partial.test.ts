import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * `stack apply` and `stack init --template` share one provisioning loop. When
 * some providers succeed and others fail, the user must be able to re-run
 * without hitting "already added": outside a terminal (CI, agents) the loop
 * rolls the successful adds back on its own, and `--no-rollback` keeps them.
 *
 * `runAdd` is replaced in a child process (bun's module mock is process-wide),
 * so "supabase" succeeds and "neon" fails without any network or real vault.
 * The real `.stack.toml` reader/writer and a fake Phantom run underneath.
 */

const CLI_DIR = join(import.meta.dir, "..");
const HARNESS = join(CLI_DIR, "..", "..", "core", "src", "__tests__", "_harness.ts");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const TOML = `[stack]\nversion = "1"\n\n[services.supabase]\nprovider = "supabase"\nsecrets = ["SUPABASE_URL"]\n`;
const LOCAL = `[stack]\nproject_id = "stk_partial01"\n\n[services.supabase]\nresource_id = "proj_live_9"\ncreated_at = "2026-12-01T00:00:00.000Z"\n`;

function runLoop(targets: string[], rollback: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "stack-provision-partial-"));
  dirs.push(dir);
  // The stub stands in for a provider that already wrote its entry
  // (supabase) and one that failed before writing anything (neon).
  writeFileSync(join(dir, ".stack.toml"), TOML);
  writeFileSync(join(dir, ".stack.local.toml"), LOCAL);
  const script = join(dir, "run.ts");
  writeFileSync(
    script,
    `import { mock } from "bun:test";
import { writeFileSync } from "node:fs";
import { setupFakePhantom } from ${JSON.stringify(HARNESS)};
const h = setupFakePhantom({ SUPABASE_URL: "https://x.supabase.co" }, { initialized: true });
const added: string[] = [];
mock.module(${JSON.stringify(join(CLI_DIR, "commands/add.ts"))}, () => ({
  runAdd: async ({ service }: { service: string }) => {
    added.push(service);
    if (service === "neon") throw new Error("Neon API returned 401");
  },
}));
try {
  const { provisionProviders } = await import(${JSON.stringify(join(CLI_DIR, "lib/provision-loop.ts"))});
  const result = await provisionProviders(${JSON.stringify(targets.map((name) => ({ name })))}, { rollback: ${rollback} });
  writeFileSync("result.json", JSON.stringify({ result, added }));
} finally {
  h.cleanup();
}
`,
  );
  const r = spawnSync(process.execPath, [script], {
    cwd: dir,
    encoding: "utf8",
    // No TTY on stdout: the non-interactive path, as in CI or an agent.
    env: { ...process.env, HOME: dir, NO_COLOR: "1", CI: "1", STACK_TELEMETRY: "0" },
    timeout: 30_000,
  });
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  return { r, dir, read };
}

describe("provisionProviders after a partial failure", () => {
  test("without a terminal, rolls back the successful adds and names what it left upstream", () => {
    const { r, read } = runLoop(["supabase", "neon"], true);
    expect(r.status).toBe(0);
    const { result, added } = JSON.parse(read("result.json"));
    // Serial, in order, and the failure did not stop the loop.
    expect(added).toEqual(["supabase", "neon"]);
    expect(result).toEqual({
      succeeded: ["supabase"],
      failures: [{ name: "neon", message: "Neon API returned 401" }],
    });
    const out = r.stdout;
    expect(out).toContain("neon: Neon API returned 401");
    expect(out).toContain("rolling back 1 partial add(s)");
    // The entry is gone, so a re-run is not blocked by "already added"…
    expect(read(".stack.toml")).not.toContain("[services.supabase]");
    expect(read(".stack.local.toml")).not.toContain("proj_live_9");
    // …and the user learns about the resource that still exists upstream.
    expect(out).toContain("upstream resource proj_live_9 was not deleted");
    expect(out).toContain("stack add supabase --use proj_live_9");
    // Headless Phantom keeps the secret; the user gets the command to remove it.
    expect(out).toContain("phantom remove SUPABASE_URL");
    expect(out).toContain("rollback complete");
  }, 35_000);

  test("rollback: false (--no-rollback) keeps the successful adds", () => {
    const { r, read } = runLoop(["supabase", "neon"], false);
    expect(r.status).toBe(0);
    const { result } = JSON.parse(read("result.json"));
    expect(result.succeeded).toEqual(["supabase"]);
    expect(result.failures.map((f: { name: string }) => f.name)).toEqual(["neon"]);
    expect(r.stdout).not.toContain("rolling back");
    expect(read(".stack.toml")).toBe(TOML);
    expect(read(".stack.local.toml")).toBe(LOCAL);
  }, 35_000);

  test("a run with no successes has nothing to roll back", () => {
    const { r, read } = runLoop(["neon"], true);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("rolling back");
    expect(read(".stack.toml")).toBe(TOML);
  }, 35_000);

  test("a run with no failures keeps everything", () => {
    const { r, read } = runLoop(["supabase"], true);
    expect(r.status).toBe(0);
    const { result } = JSON.parse(read("result.json"));
    expect(result).toEqual({ succeeded: ["supabase"], failures: [] });
    expect(r.stdout).not.toContain("rolling back");
    expect(read(".stack.toml")).toBe(TOML);
  }, 35_000);
});
