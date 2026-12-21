/**
 * `stack_status` with `json: true` is served in-process (no Node boot of the
 * CLI) and must match `stack status --json`: the same schema, exit codes and
 * error payload. Secret names only, never values.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __resetPhantomCache } from "../../core/src/phantom.ts";
import { type Harness, setupFakePhantom } from "../../core/src/__tests__/_harness.ts";
import { runCatalogTool } from "../src/local-tools.ts";

const SECRET_VALUE = "sk-test-never-printed";
let h: Harness;
let dir: string;

beforeEach(() => {
  h = setupFakePhantom({ OPENAI_API_KEY: SECRET_VALUE }, { initialized: true });
  __resetPhantomCache();
  dir = mkdtempSync(join(tmpdir(), "stack-status-local-"));
  writeFileSync(
    join(dir, ".stack.toml"),
    `[stack]\nversion = "1"\n\n[services.openai]\nprovider = "openai"\nsecrets = ["OPENAI_API_KEY"]\n`,
  );
  writeFileSync(join(dir, ".stack.local.toml"), `[stack]\nproject_id = "stk_status01"\n`);
});

afterEach(() => {
  h.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

describe("stack_status served in-process", () => {
  test("json reports config, Phantom and services for the project cwd", async () => {
    const res = await runCatalogTool("stack_status", { json: true }, dir);
    expect(res?.code).toBe(0);
    const report = JSON.parse(res?.stdout ?? "");
    expect(report.schema).toBe("ashlr.stack.status/v1");
    expect(report.config).toEqual({ present: true, project_id: "stk_status01", template: null });
    expect(report.phantom.installed).toBe(true);
    expect(report.phantom.secret_count).toBe(1);
    expect(report.services.map((s: { name: string }) => s.name)).toEqual(["openai"]);
    expect(res?.stdout).not.toContain(SECRET_VALUE);
  });

  test("a project without .stack.toml still reports, pointing at init", async () => {
    const empty = mkdtempSync(join(tmpdir(), "stack-status-local-empty-"));
    try {
      const res = await runCatalogTool("stack_status", { json: true }, empty);
      expect(res?.code).toBe(0);
      const report = JSON.parse(res?.stdout ?? "");
      expect(report.config.present).toBe(false);
      expect(report.next_step.command).toBe("stack init");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test("an unreadable config returns the CLI's error payload and exit 1", async () => {
    writeFileSync(join(dir, ".stack.toml"), "[stack\nnot toml");
    const res = await runCatalogTool("stack_status", { json: true }, dir);
    expect(res?.code).toBe(1);
    expect(JSON.parse(res?.stdout ?? "").schema).toBe("ashlr.stack.error/v1");
  });
});
