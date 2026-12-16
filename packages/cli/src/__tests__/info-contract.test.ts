import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Harness, setupFakePhantom } from "../../../core/src/__tests__/_harness.ts";
import { CLI_ENTRY } from "./_cli.ts";

/**
 * `stack info <service>` public contract beyond the `--json` happy path
 * (info-env-json.test.ts): the human report's provider block (resource,
 * region, auth, created-by, docs, dashboard, mcp, meta), its healthcheck
 * line, and the three-state `in_vault` field — true, false, and null when
 * the vault cannot be read at all. A vault that cannot be read must never
 * read as "missing": `? unknown` / `in_vault: null`, not `○ missing`.
 */

// Subprocess CLI tests can exceed Bun's 5s default under CI or host contention.
setDefaultTimeout(30_000);

let dir: string;
let home: string;
let h: Harness | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stack-info-contract-"));
  home = mkdtempSync(join(tmpdir(), "stack-info-contract-home-"));
});

afterEach(() => {
  h?.cleanup();
  h = undefined;
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const STACK_TOML = `[stack]
version = "1"

[services.openai]
provider = "openai"
secrets = ["OPENAI_API_KEY"]

[[environments]]
name = "dev"
default = true
`;

const STACK_TOML_MCP = `[stack]
version = "1"

[services.openai]
provider = "openai"
secrets = ["OPENAI_API_KEY"]
mcp = "openai"

[[environments]]
name = "dev"
default = true
`;

const LOCAL_TOML = `[stack]
project_id = "stk_test01"

[services.openai]
resource_id = "proj_abc"
region = "us-east-1"
created_at = "2026-10-01T00:00:00.000Z"
created_by = "mason"
meta = { plan = "team" }
`;

function writeProject(stackToml = STACK_TOML, localToml?: string): void {
  writeFileSync(join(dir, ".stack.toml"), stackToml);
  if (localToml !== undefined) writeFileSync(join(dir, ".stack.local.toml"), localToml);
}

/**
 * PATH without Phantom: only the running bun and the POSIX toolchain. Any
 * `phantom` on the real machine stays invisible to the child.
 */
function envNoPhantom(): NodeJS.ProcessEnv {
  return {
    PATH: `${dirname(process.execPath)}${process.platform === "win32" ? ";" : ":"}/usr/bin:/bin`,
    HOME: home,
    NO_COLOR: "1",
    CI: "1",
    STACK_NO_UPDATE_CHECK: "1",
    STACK_TELEMETRY: "0",
    DO_NOT_TRACK: "1",
  };
}

function info(args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, [CLI_ENTRY, "info", ...args], {
    encoding: "utf8",
    cwd: dir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  return {
    code: result.status,
    stdout: result.stdout ?? "",
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

describe("stack info human report", () => {
  it("renders the provider block: resource, region, auth, created-by, docs, dash, mcp and meta", () => {
    h = setupFakePhantom({ OPENAI_API_KEY: "sk-test" });
    writeProject(STACK_TOML_MCP, LOCAL_TOML);
    const r = info(["openai"], { ...process.env, NO_COLOR: "1", CI: "1" });
    expect(r.code).toBe(0);
    for (const line of [
      "resource: proj_abc",
      "region:   us-east-1",
      "auth:     api_key",
      "created:  2026-10-01T00:00:00.000Z by mason",
      "docs:     https://platform.openai.com/docs/api-reference",
      "dash:     https://platform.openai.com",
      "mcp:      openai",
      'meta:     {"plan":"team"}',
    ]) {
      expect(r.out).toContain(line);
    }
  });

  it("marks unprovisioned services and omits fields the config does not set", () => {
    h = setupFakePhantom({ OPENAI_API_KEY: "sk-test" });
    writeProject();
    const r = info(["openai"], { ...process.env, NO_COLOR: "1", CI: "1" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("resource: (not provisioned)");
    expect(r.out).not.toContain("region:");
    expect(r.out).not.toContain("mcp:");
    expect(r.out).not.toContain("meta:");
  });

  it("prints the healthcheck verdict line naming the unreadable secret", () => {
    // No Phantom: the vault cannot be read, so the api-key healthcheck reports
    // the secret as missing-from-vault (an error verdict, not a crash).
    writeProject(STACK_TOML, LOCAL_TOML);
    const r = info(["openai"], envNoPhantom());
    expect(r.code).toBe(0);
    expect(r.out).toContain("error: OPENAI_API_KEY missing from vault");
  });
});

describe("stack info --json vault presence contract", () => {
  it("in_vault is null for every secret when Phantom is absent", () => {
    writeProject(STACK_TOML, LOCAL_TOML);
    const r = info(["openai", "--json"], envNoPhantom());
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report.schema).toBe("ashlr.stack.info/v1");
    expect(report.secrets).toEqual([{ name: "OPENAI_API_KEY", in_vault: null }]);
    expect(report.health).toEqual({
      kind: "error",
      detail: "OPENAI_API_KEY missing from vault",
    });
  });

  it("in_vault is per-secret true/false once the vault is readable", () => {
    h = setupFakePhantom({ OPENAI_API_KEY: "sk-test" });
    writeProject(`[stack]
version = "1"

[services.supabase]
provider = "supabase"
secrets = ["SUPABASE_URL", "SUPABASE_ANON_KEY"]

[services.openai]
provider = "openai"
secrets = ["OPENAI_API_KEY"]
`);
    const r = info(["supabase", "--json"], { ...process.env, NO_COLOR: "1", CI: "1" });
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report.secrets).toEqual([
      { name: "SUPABASE_URL", in_vault: false },
      { name: "SUPABASE_ANON_KEY", in_vault: false },
    ]);
    const openai = info(["openai", "--json"], { ...process.env, NO_COLOR: "1", CI: "1" });
    expect(JSON.parse(openai.stdout).secrets).toEqual([{ name: "OPENAI_API_KEY", in_vault: true }]);
  });

  it("carries the config fields an agent needs: docs, dashboard, mcp, meta, created_by", () => {
    h = setupFakePhantom({ OPENAI_API_KEY: "sk-test" });
    writeProject(STACK_TOML_MCP, LOCAL_TOML);
    const r = info(["openai", "--json"], { ...process.env, NO_COLOR: "1", CI: "1" });
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report).toMatchObject({
      schema: "ashlr.stack.info/v1",
      service: "openai",
      provider: "openai",
      display_name: "OpenAI",
      category: "ai",
      auth_kind: "api_key",
      resource_id: "proj_abc",
      region: "us-east-1",
      created_at: "2026-10-01T00:00:00.000Z",
      created_by: "mason",
      docs: "https://platform.openai.com/docs/api-reference",
      dashboard: "https://platform.openai.com",
      mcp: "openai",
      meta: { plan: "team" },
    });
  });

  it("resolves a service whose name differs from its provider", () => {
    h = setupFakePhantom({ OPENAI_API_KEY: "sk-test" });
    writeProject(`[stack]
version = "1"

[services.brain]
provider = "openai"
secrets = ["OPENAI_API_KEY"]
`);
    const r = info(["brain", "--json"], { ...process.env, NO_COLOR: "1", CI: "1" });
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report.service).toBe("brain");
    expect(report.provider).toBe("openai");
    expect(report.display_name).toBe("OpenAI");
  });
});
