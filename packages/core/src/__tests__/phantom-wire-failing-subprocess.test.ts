import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeChild, placeInertPhantom } from "./_harness.ts";

type Script = (args: string[]) => {
  code?: number;
  stdout?: string;
  stderr?: string;
  error?: string;
};
let script: Script = () => ({ code: 0 });
const calls: string[][] = [];

function fakeSpawn(_bin: string, args: string[]) {
  calls.push(args);
  return fakeChild(() => script(args));
}

import { wirePhantomForRecipe } from "../ai/phantom-wire.ts";
import { __resetPhantomCache, __setPhantomSpawn } from "../phantom.ts";

describe("ai/phantom-wire with a stubbed failing subprocess", () => {
  let dir: string;
  let savedPath: string | undefined;
  const recipe = {
    id: "stripe-only",
    query: "payments",
    createdAt: "2026-04-18T00:00:00.000Z",
    providers: [{ name: "stripe" }, { name: "neon" }],
  };

  beforeEach(() => {
    savedPath = process.env.PATH;
    dir = realpathSync(mkdtempSync(join(tmpdir(), "wire-stub-")));
    placeInertPhantom(dir);
    process.env.PATH = dir;
    calls.length = 0;
    __resetPhantomCache();
    __setPhantomSpawn(fakeSpawn as never);
  });
  afterEach(() => {
    __setPhantomSpawn();
    if (savedPath === undefined) Reflect.deleteProperty(process.env, "PATH");
    else process.env.PATH = savedPath;
    __resetPhantomCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it("skips every provider, still writes the stub, and never writes the vault when `phantom list` exits non-zero", async () => {
    script = (args) =>
      args[0] === "--version"
        ? { code: 0, stdout: "phantom 0.7.9\n" }
        : { code: 1, stderr: "vault locked" };

    const result = await wirePhantomForRecipe(recipe, { cwd: dir });

    expect(result).toEqual({
      present: [],
      missing: [],
      webhooks: [join(dir, ".stack/webhooks/stripe.ts")],
      skipped: ["stripe", "neon"],
    });
    expect(existsSync(join(dir, ".stack/webhooks/stripe.ts"))).toBe(true);
    // The failed list is followed by the install probe, which tells a locked
    // vault apart from a missing Phantom.
    expect(calls).toEqual([["list", "--json"], ["--version"]]);
  });

  it("treats a spawn ENOENT as Phantom missing: skips providers and writes stubs", async () => {
    script = () => ({ error: "ENOENT" });

    const result = await wirePhantomForRecipe(recipe, { cwd: dir });

    expect(result.skipped).toEqual(["stripe", "neon"]);
    expect(result.present).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(result.webhooks).toEqual([join(dir, ".stack/webhooks/stripe.ts")]);
    expect(calls).toEqual([["list", "--json"], ["--version"]]);
  });

  it("reports a failed version probe as skipped even when it prints a version", async () => {
    script = () => ({ code: 1, stdout: "phantom 0.7.9\n", stderr: "probe failed" });

    expect(await wirePhantomForRecipe(recipe, { cwd: dir })).toEqual({
      present: [],
      missing: [],
      webhooks: [join(dir, ".stack/webhooks/stripe.ts")],
      skipped: ["stripe", "neon"],
    });
    // The complete spawn log rules out any mutation: one failed read, then the probe.
    expect(calls).toEqual([["list", "--json"], ["--version"]]);
  });

  it("skips providers when `phantom list --json` prints unparseable output", async () => {
    script = (args) => (args[0] === "--version" ? { code: 0 } : { code: 0, stdout: "not json" });

    const result = await wirePhantomForRecipe(recipe, { cwd: dir });

    expect(result.skipped).toEqual(["stripe", "neon"]);
    expect(result.webhooks).toHaveLength(1);
    expect(calls.every((a) => a[0] !== "add")).toBe(true);
  });
});
