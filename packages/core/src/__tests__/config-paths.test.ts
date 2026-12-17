import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CONFIG_FILENAME,
  LOCAL_FILENAME,
  randomProjectId,
  readConfig,
  resolveLocalConfigPath,
} from "../config.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("randomProjectId", () => {
  test("is stk_ plus 12 lowercase hex characters and differs per call", () => {
    const ids = new Set(Array.from({ length: 50 }, randomProjectId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^stk_[0-9a-f]{12}$/);
  });
});

describe("resolveLocalConfigPath", () => {
  test("names the uncommitted instance file next to the committed shape", () => {
    // resolve() adds the drive letter on Windows (D:\proj), so compare against the same resolution.
    expect(resolveLocalConfigPath("/proj")).toBe(resolve(join("/proj", LOCAL_FILENAME)));
    expect(LOCAL_FILENAME).not.toBe(CONFIG_FILENAME);
  });
});

describe("readConfig on an unreadable shape file", () => {
  test("names the path and the cause instead of leaking a raw errno", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "stack-cfg-"));
    dirs.push(cwd);
    mkdirSync(join(cwd, CONFIG_FILENAME)); // a directory where the file should be
    const err = await readConfig(cwd).then(
      () => undefined,
      (e: unknown) => e as { code?: string; message: string },
    );
    expect(err?.code).toBe("CONFIG_UNREADABLE");
    expect(err?.message).toContain(CONFIG_FILENAME);
    expect(err?.message).toContain("directory");
  });
});
