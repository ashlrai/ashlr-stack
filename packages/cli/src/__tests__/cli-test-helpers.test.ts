import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { CLI_ENTRY, runCli, tmpDirs } from "./_cli.ts";

/**
 * The shared spawn-test helpers in `_cli.ts`. Every CLI spawn test leans on
 * them, so a regression here would otherwise show up as leaked temp
 * directories or as a killed child reported as exit 0.
 */

const newTmp = tmpDirs();
const seen: string[] = [];

describe("tmpDirs", () => {
  test("creates a directory under the OS temp dir with the given prefix", () => {
    const dir = newTmp("stack-helpers-");
    expect(existsSync(dir)).toBe(true);
    expect(basename(dir).startsWith("stack-helpers-")).toBe(true);
    const tracked = join(mkdtempSync(join(tmpdir(), "stack-helpers-tracked-")), "nested");
    mkdirSync(tracked);
    expect(newTmp.track(tracked)).toBe(tracked);
    seen.push(dir, tracked);
  });

  test("removes created and tracked directories after the test that made them", () => {
    expect(seen).toHaveLength(2);
    for (const dir of seen) expect(existsSync(dir)).toBe(false);
    // The parent of the tracked directory was never handed over; tidy it here.
    newTmp.track(join(seen[1] as string, ".."));
  });
});

describe("runCli", () => {
  test("runs the source entry and returns its output and exit status", () => {
    expect(existsSync(CLI_ENTRY)).toBe(true);
    const r = runCli(["--version"], newTmp("stack-helpers-run-"));
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/\d+\.\d+\.\d+/);
  });

  test("sets CI=1 by default and lets the caller override it", () => {
    const cwd = newTmp("stack-helpers-env-");
    expect(runCli(["no-such-command"], cwd).stderr).toContain("[error]");
    // `bun test` sets NODE_ENV=test, which also selects the bracketed form.
    const plain = { CI: "false", NODE_ENV: "production", TEST: "" };
    expect(runCli(["no-such-command"], cwd, plain).stderr).toContain(" ERROR ");
  });

  test("inheritEnv: false hands the child only the given env, without CI", () => {
    const cwd = newTmp("stack-helpers-sealed-");
    const home = newTmp("stack-helpers-sealed-home-");
    const r = runCli(
      ["no-such-command"],
      cwd,
      { PATH: process.env.PATH, HOME: home, NO_COLOR: "1" },
      { inheritEnv: false },
    );
    expect(r.code).toBe(1);
    // No CI and no NODE_ENV=test from the runner: the plain usage form.
    expect(r.stderr).toContain(" ERROR ");
    expect(r.stderr).not.toContain("[error]");
  });

  test("a child killed by the timeout reports fallbackCode, 0 unless given", () => {
    const cwd = newTmp("stack-helpers-timeout-");
    expect(runCli(["--version"], cwd, {}, { timeout: 1 }).code).toBe(0);
    expect(runCli(["--version"], cwd, {}, { timeout: 1, fallbackCode: -1 }).code).toBe(-1);
  });
});
