import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FakeChildResult, fakeChild, placeInertPhantom } from "../__tests__/_harness.ts";
import { StackError } from "../errors.ts";
import {
  __resetPhantomCache,
  __setPhantomSpawn,
  exec,
  isPhantomInstalled,
  listSecrets,
  readVault,
} from "../phantom.ts";
import { wirePhantomForRecipe } from "./phantom-wire.ts";
import type { Recipe } from "./recipe.ts";

// Stubbed `phantom` subprocess, like the sibling phantom-wire-*.test.ts files,
// extended for the failure shapes a spawned child can report that a clean exit
// cannot: a signal that killed it, a `close` with no exit code, and spawn
// errors beyond ENOENT. `script` answers per argv, so `--version` can succeed
// while the inventory read fails. `calls` records every argv: whatever the
// failure, wiring may only ever probe (`--version`) or read (`list --json`) —
// never a mutating verb.
type ScriptResult = FakeChildResult;
let script: (args: string[]) => ScriptResult = () => ({ code: 0 });
let calls: string[][] = [];

function fakeSpawn(_bin: string, args: string[]) {
  calls.push([...args]);
  return fakeChild(() => {
    const r = script(args);
    return r.error ? { ...r, errorMessage: `spawn phantom ${r.error}` } : r;
  });
}

const INSTALLED: ScriptResult = { code: 0, stdout: "phantom 0.7.9\n" };

// `--version` answers; the inventory read fails as each test scripted it.
const failList = (result: ScriptResult) => (args: string[]) =>
  args[0] === "list" ? result : INSTALLED;

const RECIPE: Recipe = {
  id: "wire-errors",
  query: "payments",
  createdAt: "2026-04-18T00:00:00.000Z",
  providers: [{ name: "stripe" }, { name: "neon" }],
};

describe("ai/phantom-wire subprocess errors", () => {
  let savedPath: string | undefined;
  let binDir: string;
  let projectDir: string;
  let stubPath: string;

  beforeEach(() => {
    savedPath = process.env.PATH;
    binDir = realpathSync(mkdtempSync(join(tmpdir(), "wire-errors-bin-")));
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), "wire-errors-")));
    placeInertPhantom(binDir);
    process.env.PATH = binDir;
    stubPath = join(projectDir, ".stack/webhooks/stripe.ts");
    script = () => ({ code: 0 });
    calls = [];
    __resetPhantomCache();
    __setPhantomSpawn(fakeSpawn as never);
  });

  afterEach(() => {
    __setPhantomSpawn();
    if (savedPath === undefined) Reflect.deleteProperty(process.env, "PATH");
    else process.env.PATH = savedPath;
    __resetPhantomCache();
    rmSync(binDir, { recursive: true, force: true });
    rmSync(projectDir, { recursive: true, force: true });
  });

  it("reaches the caller as a failed read, never as success, when `list` is killed mid-stream", async () => {
    // SIGKILL lands after stdout already carried a valid-looking inventory. A
    // killed child cannot attest a completed read, so those bytes must never
    // legitimize the name they contain.
    script = failList({
      code: null,
      signal: "SIGKILL",
      stdout: '[{"name":"STRIPE_SECRET_KEY"}]',
    });

    // exec() reports the close fields faithfully: a non-zero code, the signal,
    // and a "signal" completion — distinguishable from a clean exit on its own.
    const execResult = await exec(["list", "--json"], {
      cwd: projectDir,
      allowFailure: true,
    });
    expect(execResult).toMatchObject({ code: 1, signal: "SIGKILL", completion: "signal" });
    expect(execResult.code).not.toBe(0);

    // listSecrets' caller gets the typed unavailable-inventory error, not the
    // plausible name the dying child emitted.
    await expect(listSecrets(projectDir)).rejects.toMatchObject({
      code: "PHANTOM_METADATA_UNAVAILABLE",
      message: expect.stringContaining(
        "Phantom secret inventory is unavailable; stored names are unknown.",
      ),
    });

    // And the wire caller sees every provider skipped — never `present` or
    // `missing`, which only a completed read can justify.
    expect(await wirePhantomForRecipe(RECIPE, { cwd: projectDir })).toEqual({
      present: [],
      missing: [],
      webhooks: [stubPath],
      skipped: ["stripe", "neon"],
    });
    expect(existsSync(stubPath)).toBe(true);
    expect(calls).toEqual([
      ["list", "--json"],
      ["list", "--json"],
      ["--version"],
      ["list", "--json"],
    ]);
  });

  it("keeps a `close` with no exit code and no signal unknown, never a completed read", async () => {
    script = failList({ code: null });

    const execResult = await exec(["list", "--json"], {
      cwd: projectDir,
      allowFailure: true,
    });
    // No exit status and no signal: completion stays "unknown" and the code is
    // non-zero — there is nothing a caller could mistake for success.
    expect(execResult).toMatchObject({ code: 1, completion: "unknown" });
    expect(execResult.signal).toBeUndefined();

    await expect(listSecrets(projectDir)).rejects.toMatchObject({
      code: "PHANTOM_METADATA_UNAVAILABLE",
    });
    expect(await wirePhantomForRecipe(RECIPE, { cwd: projectDir })).toEqual({
      present: [],
      missing: [],
      webhooks: [stubPath],
      skipped: ["stripe", "neon"],
    });
  });

  it.each(["EACCES", "EMFILE"])(
    "delivers a refused `list` spawn (%s) to its caller unwrapped, never as an empty vault",
    async (errno) => {
      // ENOENT has a typed mapping (Phantom missing); every other spawn error
      // reaches the caller as itself — unwrapped, not downgraded to a fake
      // inventory or a not-installed hint.
      script = failList({ error: errno });

      await expect(exec(["list", "--json"], { cwd: projectDir })).rejects.toMatchObject({
        code: errno,
      });
      const err = await listSecrets(projectDir).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: errno });
      expect(err).not.toBeInstanceOf(StackError);

      // The wire caller still gets a faithful answer: providers are skipped —
      // the refused spawn never becomes `present`, `missing`, or an empty list.
      expect(await wirePhantomForRecipe(RECIPE, { cwd: projectDir })).toEqual({
        present: [],
        missing: [],
        webhooks: [stubPath],
        skipped: ["stripe", "neon"],
      });
      expect(calls).toEqual([
        ["list", "--json"],
        ["list", "--json"],
        ["--version"],
        ["list", "--json"],
      ]);
    },
  );

  it("treats a binary that vanishes between probe and read as missing — never an empty vault", async () => {
    // `--version` answered, then `list` hits ENOENT: the not-installed mapping
    // surfaces mid-wiring, and `skipped` keeps the providers' secrets unknown —
    // `missing` would falsely claim they were verified absent.
    script = failList({ error: "ENOENT" });

    await expect(listSecrets(projectDir)).rejects.toMatchObject({
      code: "PHANTOM_NOT_INSTALLED",
    });
    expect(await wirePhantomForRecipe(RECIPE, { cwd: projectDir })).toEqual({
      present: [],
      missing: [],
      webhooks: [stubPath],
      skipped: ["stripe", "neon"],
    });
    expect(calls).toEqual([["list", "--json"], ["--version"], ["list", "--json"]]);
  });

  it.each<[string, ScriptResult]>([
    ["a refused spawn (EACCES)", { error: "EACCES" }],
    ["a signal kill (SIGTERM)", { code: null, signal: "SIGTERM" }],
  ])(
    "maps %s on the `--version` probe to not-installed, never to a working phantom",
    async (_label, probeResult) => {
      // A broken binary fails `list` as well; the probe after it decides.
      script = (args) =>
        args[0] === "--version" ? probeResult : { code: 1, stderr: "phantom: broken" };

      const expected = {
        present: [],
        missing: [],
        webhooks: [stubPath],
        skipped: ["stripe", "neon"],
      };
      expect(await wirePhantomForRecipe(RECIPE, { cwd: projectDir })).toEqual(expected);
      expect(existsSync(stubPath)).toBe(true);
      expect(calls).toEqual([["list", "--json"], ["--version"]]);

      // A failed probe is cached for the process: a repeat request reports the
      // same skipped result without spawning Phantom again.
      expect(await wirePhantomForRecipe(RECIPE, { cwd: projectDir })).toEqual(expected);
      expect(calls).toEqual([["list", "--json"], ["--version"]]);
    },
  );

  it("does not cache a failed inventory read: the next call reports the recovered vault truthfully", async () => {
    let listCalls = 0;
    script = (args) => {
      if (args[0] !== "list") return INSTALLED;
      listCalls += 1;
      return listCalls === 1
        ? { code: 1, stderr: "vault locked" }
        : { code: 0, stdout: '[{"name":"STRIPE_SECRET_KEY"}]' };
    };

    // The first caller gets the failure: both providers skipped, nothing
    // claimed present or missing.
    expect(await wirePhantomForRecipe(RECIPE, { cwd: projectDir })).toEqual({
      present: [],
      missing: [],
      webhooks: [stubPath],
      skipped: ["stripe", "neon"],
    });

    // The failure is not latched: once `list` answers, the next caller gets
    // the real split — stored names present, absent names missing.
    expect(await wirePhantomForRecipe(RECIPE, { cwd: projectDir })).toEqual({
      present: ["stripe:STRIPE_SECRET_KEY"],
      missing: ["neon:NEON_API_KEY", "neon:DATABASE_URL"],
      webhooks: [stubPath],
      skipped: [],
    });
    expect(calls).toEqual([["list", "--json"], ["--version"], ["list", "--json"]]);
  });

  it("rejects to the caller when a stub write fails on top of a failed read", async () => {
    script = failList({ code: 1, stderr: "vault locked" });
    // `stripe.ts` is a directory: writeFile refuses with EISDIR after the
    // inventory read already failed.
    mkdirSync(join(projectDir, ".stack/webhooks/stripe.ts"), { recursive: true });

    // The write failure reaches the caller as the fs error itself — not a
    // WireResult carrying half-finished state a caller could read as success.
    await expect(wirePhantomForRecipe(RECIPE, { cwd: projectDir })).rejects.toMatchObject({
      code: "EISDIR",
    });
    expect(calls).toEqual([["list", "--json"], ["--version"]]);
  });

  // The install probe only runs when the read fails: a parsed inventory
  // already proves a working Phantom, so the usual read is one spawn.
  it("reads the vault with one spawn and remembers that Phantom is installed", async () => {
    script = (args) =>
      args[0] === "list" ? { stdout: '[{"name":"STRIPE_SECRET_KEY"}]' } : INSTALLED;

    expect(await listSecrets(projectDir)).toEqual(["STRIPE_SECRET_KEY"]);
    expect(calls).toEqual([["list", "--json"]]);
    // Later checks in the same process reuse the answer instead of probing.
    expect(await isPhantomInstalled()).toBe(true);
    expect(await listSecrets(projectDir)).toEqual(["STRIPE_SECRET_KEY"]);
    expect(calls).toEqual([
      ["list", "--json"],
      ["list", "--json"],
    ]);
  });

  it("readVault reports a missing Phantom as not installed and an unreadable vault as installed", async () => {
    script = () => ({ code: 1, stderr: "not phantom" });
    const missing = readVault(projectDir);
    expect(await missing.installed).toBe(false);
    await expect(missing.names).rejects.toMatchObject({ code: "PHANTOM_NOT_INSTALLED" });
    expect(calls).toEqual([["list", "--json"], ["--version"]]);

    __resetPhantomCache();
    calls = [];
    script = failList({ code: 1, stderr: "vault locked" });
    const locked = readVault(projectDir);
    expect(await locked.installed).toBe(true);
    await expect(locked.names).rejects.toMatchObject({ code: "PHANTOM_METADATA_UNAVAILABLE" });
    expect(calls).toEqual([["list", "--json"], ["--version"]]);
  });

  it("readVault spawns nothing when Phantom is not on PATH", async () => {
    process.env.PATH = projectDir;
    const vault = readVault(projectDir);
    expect(await vault.installed).toBe(false);
    await expect(vault.names).rejects.toMatchObject({ code: "PHANTOM_NOT_INSTALLED" });
    expect(calls).toEqual([]);
  });
});
