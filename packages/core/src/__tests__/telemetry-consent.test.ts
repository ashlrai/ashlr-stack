/**
 * Consent-flow contract for telemetry: the first-run prompt never opts a user
 * in without an affirmative action, never re-asks, and never prompts on a
 * non-interactive stdout.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  __setConfigDirForTesting,
  disable,
  enable,
  isEnabled,
  promptFirstRun,
} from "../telemetry.ts";

let root: string;
let dir: string;
let cfgPath: string;
let savedTty: PropertyDescriptor | undefined;
let savedEnv: string | undefined;

const readCfg = async () => JSON.parse(await readFile(cfgPath, "utf-8"));

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "stack-telemetry-consent-"));
  dir = join(root, ".ashlr", "stack");
  cfgPath = join(dir, "config.json");
  await mkdir(dir, { recursive: true });
  __setConfigDirForTesting(dir);
  savedTty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  savedEnv = process.env.STACK_TELEMETRY;
});

afterAll(async () => {
  __setConfigDirForTesting(undefined);
  if (savedTty) Object.defineProperty(process.stdout, "isTTY", savedTty);
  else Reflect.deleteProperty(process.stdout, "isTTY");
  if (savedEnv === undefined) Reflect.deleteProperty(process.env, "STACK_TELEMETRY");
  else process.env.STACK_TELEMETRY = savedEnv;
  await rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
  await rm(cfgPath, { force: true });
  Reflect.deleteProperty(process.env, "STACK_TELEMETRY");
  Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
});

describe("promptFirstRun", () => {
  test("non-TTY: declines, records that it asked, and does not opt in", async () => {
    expect(await promptFirstRun()).toBe(false);
    const cfg = await readCfg();
    expect(cfg.enabled).toBe(false);
    expect(typeof cfg.promptedAt).toBe("string");
    expect(cfg.installId).toBeUndefined();
    expect(await isEnabled()).toBe(false);
  });

  test("already prompted: returns the stored choice without rewriting it", async () => {
    const stored = { enabled: true, promptedAt: "2026-01-01T00:00:00.000Z", installId: "abc" };
    await writeFile(cfgPath, JSON.stringify(stored), "utf-8");
    expect(await promptFirstRun()).toBe(true);
    expect(await readCfg()).toEqual(stored);
  });
});

describe("enable / disable", () => {
  test("enable opts in, mints an install id and keeps it across re-enable", async () => {
    await enable();
    const first = await readCfg();
    expect(first.enabled).toBe(true);
    expect(first.installId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await isEnabled()).toBe(true);

    await disable();
    expect((await readCfg()).enabled).toBe(false);
    expect(await isEnabled()).toBe(false);

    await enable();
    expect((await readCfg()).installId).toBe(first.installId);
  });

  test("STACK_TELEMETRY=0 overrides an enabled config", async () => {
    await enable();
    process.env.STACK_TELEMETRY = "0";
    expect(await isEnabled()).toBe(false);
  });

  test("STACK_TELEMETRY=1 alone never opts in", async () => {
    process.env.STACK_TELEMETRY = "1";
    expect(await isEnabled()).toBe(false);
  });
});
