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

describe("stack_info served in-process", () => {
  test("json reports vault presence by name, matching the CLI payload", async () => {
    writeFileSync(
      join(dir, ".stack.toml"),
      `[stack]\nversion = "1"\n\n[services.anthropic]\nprovider = "anthropic"\nsecrets = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"]\n`,
    );
    const res = await runCatalogTool("stack_info", { service: "anthropic", json: true }, dir);
    expect(res?.code).toBe(0);
    const report = JSON.parse(res?.stdout ?? "");
    expect(report.schema).toBe("ashlr.stack.info/v1");
    expect(report.provider).toBe("anthropic");
    expect(report.secrets).toEqual([
      { name: "OPENAI_API_KEY", in_vault: true },
      { name: "ANTHROPIC_API_KEY", in_vault: false },
    ]);
    expect(res?.stdout).not.toContain(SECRET_VALUE);
  });

  test("an unknown service is the CLI's error payload with exit 1", async () => {
    const res = await runCatalogTool("stack_info", { service: "opnai", json: true }, dir);
    expect(res?.code).toBe(1);
    const payload = JSON.parse(res?.stdout ?? "");
    expect(payload.schema).toBe("ashlr.stack.error/v1");
    expect(payload.error).toContain("Did you mean openai?");
  });

  test("a missing project is an error payload, and non-JSON still spawns", async () => {
    const empty = mkdtempSync(join(tmpdir(), "stack-info-local-empty-"));
    try {
      const res = await runCatalogTool("stack_info", { service: "openai", json: true }, empty);
      expect(res?.code).toBe(1);
      expect(typeof JSON.parse(res?.stdout ?? "").error).toBe("string");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
    expect(await runCatalogTool("stack_info", { service: "openai" }, dir)).toBeUndefined();
  });
});
