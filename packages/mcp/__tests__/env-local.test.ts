/**
 * `stack_env_show` / `stack_env_diff` with `json: true` are served in-process
 * (one `phantom list --json` read instead of a fresh Node boot of the CLI) and
 * must match the CLI's `env show|diff --json` payloads and exit codes. Secret
 * names only, never values.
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
  h = setupFakePhantom({ OPENAI_API_KEY: SECRET_VALUE, LEFTOVER_TOKEN: "x" }, { initialized: true });
  __resetPhantomCache();
  dir = mkdtempSync(join(tmpdir(), "stack-env-local-"));
  writeFileSync(
    join(dir, ".stack.toml"),
    `[stack]\nversion = "1"\n\n[services.openai]\nprovider = "openai"\nsecrets = ["OPENAI_API_KEY"]\n\n[services.resend]\nprovider = "resend"\nsecrets = ["RESEND_API_KEY"]\n`,
  );
});

afterEach(() => {
  h.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

describe("env tools served in-process", () => {
  test("stack_env_show json reports vault presence by name", async () => {
    const res = await runCatalogTool("stack_env_show", { json: true }, dir);
    expect(res?.code).toBe(0);
    const report = JSON.parse(res?.stdout ?? "");
    expect(report.schema).toBe("ashlr.stack.env/v1");
    expect(report.env).toBe("dev");
    expect(report.missing).toEqual(["RESEND_API_KEY"]);
    expect(report.orphans).toEqual(["LEFTOVER_TOKEN"]);
    expect(report.totals).toEqual({ declared: 2, in_vault: 2 });
    expect(res?.stdout).not.toContain(SECRET_VALUE);
  });

  test("stack_env_diff json exits 1 and names the missing secret and service", async () => {
    const res = await runCatalogTool("stack_env_diff", { json: true }, dir);
    expect(res?.code).toBe(1);
    expect(JSON.parse(res?.stdout ?? "")).toEqual({
      schema: "ashlr.stack.env-diff/v1",
      ok: false,
      missing: [{ name: "RESEND_API_KEY", service: "resend" }],
      totals: { declared: 2, missing: 1 },
    });
  });

  test("a missing project returns the CLI's error payload", async () => {
    const empty = mkdtempSync(join(tmpdir(), "stack-env-local-empty-"));
    try {
      const res = await runCatalogTool("stack_env_show", { json: true }, empty);
      expect(res?.code).toBe(1);
      expect(typeof JSON.parse(res?.stdout ?? "").error).toBe("string");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test("non-JSON forms still spawn the CLI", async () => {
    expect(await runCatalogTool("stack_env_show", {}, dir)).toBeUndefined();
    expect(await runCatalogTool("stack_env_diff", { json: false }, dir)).toBeUndefined();
  });
});
