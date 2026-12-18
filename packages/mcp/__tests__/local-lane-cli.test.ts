import { expect, test } from "bun:test";
import { join } from "node:path";
import { runSmoke } from "../src/local-lane.ts";

const lane = join(import.meta.dir, "..", "src", "local-lane.ts");
const stack = { id: "stack", command: process.execPath, args: [join(import.meta.dir, "..", "src", "server.ts")] };

const run = (...args: string[]) =>
  Bun.spawnSync([process.execPath, lane, ...args], { stdout: "pipe", stderr: "pipe" });

test("an unknown command prints usage and exits 2", () => {
  const r = run("bogus");
  expect(r.exitCode).toBe(2);
  expect(r.stderr.toString()).toContain("usage:");
});

test("serve rejects an out-of-range or non-numeric --port with exit 2", () => {
  for (const port of ["70000", "-1", "abc", "1.5"]) {
    const r = run("serve", "--port", port);
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain("--port must be an integer");
  }
});

test("smoke fails closed when the routed read-only call is unavailable", async () => {
  // Only the stack upstream: it lists tools, but the lexicon call the smoke test routes is absent.
  const report = await runSmoke({ upstreams: [stack] });
  expect(report.ok).toBe(false);
  expect(report.call).toEqual({ name: "lexicon__list_terms", ok: false });
  expect(report.upstreams.stack?.ok).toBe(true);
  expect(report.tools).toBeGreaterThan(0);
  expect(report.endpoint.startsWith("http://127.0.0.1:")).toBe(true);
}, 60_000);

test("smoke fails when an upstream is dead, and reports why", async () => {
  const dead = { id: "lexicon", command: "ashlr-no-such-binary-for-lane-test", args: [] };
  const report = await runSmoke({ upstreams: [stack, dead] });
  expect(report.ok).toBe(false);
  expect(report.upstreams.lexicon?.ok).toBe(false);
  expect(report.upstreams.lexicon?.error).toBeTruthy();
  expect(report.upstreams.lexicon?.error).toContain(
    "could not start `ashlr-no-such-binary-for-lane-test`",
  );
  expect(report.upstreams.lexicon?.error).toContain("installed and on PATH");
}, 60_000);
