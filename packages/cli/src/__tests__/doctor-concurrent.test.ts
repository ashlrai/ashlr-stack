import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Harness, setupFakePhantom } from "../../../core/src/__tests__/_harness.ts";
import type { Provider } from "../../../core/src/providers/_base.ts";
import { tryRevealSecret } from "../../../core/src/providers/_helpers.ts";
import { providers } from "../../../core/src/providers/index.ts";
import { runDoctorChecks } from "../commands/doctor.ts";

/**
 * `stack doctor` checks services together, so wall time is the slowest
 * healthcheck rather than the sum, and each service keeps its own verdict.
 */

const saved = { ...providers };
let inFlight = 0;
let peak = 0;
let h: Harness | undefined;
let dir: string | undefined;

afterEach(() => {
  for (const key of Object.keys(providers)) delete providers[key];
  Object.assign(providers, saved);
  h?.cleanup();
  h = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function stub(name: string, delayMs: number, secret?: string): Provider {
  return {
    name,
    displayName: name,
    category: "database",
    authKind: "api_key",
    login: async () => ({ token: "t", identity: { id: "u" } }),
    provision: async () => ({ id: "r", displayName: "r" }),
    materialize: async () => ({ secrets: {} }),
    healthcheck: async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      if (secret) await tryRevealSecret(secret);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      inFlight--;
      return { kind: "error", detail: `${name} down` };
    },
  };
}

describe("doctor healthchecks", () => {
  it("run concurrently, keep config order, and keep refusals per service", async () => {
    h = setupFakePhantom({ A_KEY: "a", B_KEY: "b" });
    dir = mkdtempSync(join(tmpdir(), "stack-doctor-conc-"));
    writeFileSync(join(dir, ".stack.local.toml"), `[stack]\nproject_id = "stk_test01"\n`);
    providers.slowa = async () => stub("slowa", 50, "A_KEY");
    providers.slowb = async () => stub("slowb", 50, "B_KEY");
    providers.slowc = async () => stub("slowc", 50);
    const entry = (provider: string) => ({ provider, secrets: [] });
    inFlight = 0;
    peak = 0;
    const checks = await runDoctorChecks(
      {
        slowa: entry("slowa"),
        slowb: entry("slowb"),
        slowc: entry("slowc"),
      } as never,
      { cwd: dir, interactive: false, log: () => {} },
      new Set(["A_KEY"]),
    );

    expect(checks.map((c) => c.name)).toEqual(["slowa", "slowb", "slowc"]);
    // A's token is stored but unrevealable here: unchecked. B's is not in the inventory: error.
    expect(checks.map((c) => c.status)).toEqual(["unchecked", "error", "error"]);
    expect(checks[0]?.detail).toContain("A_KEY");
    expect(checks[1]?.detail).toBe("slowb down");
    // Load-proof: all three were in flight at once (sequential would peak at 1).
    expect(peak).toBe(3);
  });
});
