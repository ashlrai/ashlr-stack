import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type Harness,
  prependPath,
  setupFakePhantom,
  writeShimmedExecutable,
} from "../../../core/src/__tests__/_harness.ts";
import { CLI_ENTRY } from "./_cli.ts";

/**
 * `stack import` contract edges the happy-path suites do not pin:
 *
 *   - Phantom missing: `--json` is a typed `{error}` exit 1 while `--dryRun`
 *     still previews (human warns, JSON reports `phantom_installed: false`).
 *   - `services_kept` names configured services the import must not clobber,
 *     next to `services_added` for the new ones.
 *   - A mid-import `phantom add` failure reports `{error, stored}` — what
 *     reached the vault before the failure — so a caller can tell a clean
 *     failure from a partial one.
 *   - An env file whose values are all empty stores nothing yet still wires
 *     the detected services in .stack.toml (names only, never a value).
 */

// Subprocess CLI tests can exceed Bun's 5s default under CI or host contention.
setDefaultTimeout(30_000);

const NEW_VALUE = "re_contract_test_value";

let dir: string;
let home: string;
let h: Harness | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stack-import-contract-"));
  home = mkdtempSync(join(tmpdir(), "stack-import-contract-home-"));
});

afterEach(() => {
  h?.cleanup();
  h = undefined;
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const PHANTOM_MISSING =
  "Phantom Secrets is required but not found on PATH. Install with: brew install ashlrai/phantom/phantom";

/** PATH without Phantom: the running bun plus the POSIX toolchain only. */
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

function envWithHarness(): NodeJS.ProcessEnv {
  return { ...process.env, NO_COLOR: "1", CI: "1" };
}

function stack(args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    encoding: "utf8",
    cwd: dir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  return {
    code: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

const writeEnv = (text: string, name = ".env") => writeFileSync(join(dir, name), text);

describe("stack import without Phantom", () => {
  it("--json refuses before any write and names the install command", () => {
    writeEnv(`OPENAI_API_KEY=${NEW_VALUE}\n`);
    const r = stack(["import", "--json"], envNoPhantom());
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout)).toEqual({ error: PHANTOM_MISSING });
    expect(existsSync(join(dir, ".stack.toml"))).toBe(false);
  });

  it("human run refuses before any write and names the install command", () => {
    writeEnv(`OPENAI_API_KEY=${NEW_VALUE}\n`);
    const r = stack(["import"], envNoPhantom());
    expect(r.code).toBe(1);
    expect(r.out).toContain(PHANTOM_MISSING);
    expect(r.out).not.toContain("Imported");
    expect(r.out).not.toContain(NEW_VALUE);
    expect(existsSync(join(dir, ".stack.toml"))).toBe(false);
  });

  it("--json --dryRun still previews with phantom_installed: false", () => {
    writeEnv(`OPENAI_API_KEY=${NEW_VALUE}\nMY_APP_FLAG=x\n`);
    const r = stack(["import", "--json", "--dryRun"], envNoPhantom());
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report).toMatchObject({
      schema: "ashlr.stack.import/v1",
      dry_run: true,
      phantom_installed: false,
      providers: { openai: ["OPENAI_API_KEY"] },
      unattributed: ["MY_APP_FLAG"],
      stored: [],
      services_added: [],
    });
    expect(r.stdout).not.toContain(NEW_VALUE);
    expect(existsSync(join(dir, ".stack.toml"))).toBe(false);
  });

  it("human --dryRun warns that Phantom is missing and previews anyway", () => {
    writeEnv(`OPENAI_API_KEY=${NEW_VALUE}\n`);
    const r = stack(["import", "--dryRun"], envNoPhantom());
    expect(r.code).toBe(0);
    expect(r.out).toContain("Phantom not installed — dry-run mode will still preview.");
    expect(r.out).toContain("1 providers detected");
    expect(r.out).toContain("dry-run: nothing written");
    expect(r.out).not.toContain(NEW_VALUE);
    expect(existsSync(join(dir, ".stack.toml"))).toBe(false);
  });
});

describe("stack import --json service wiring", () => {
  it("keeps a configured service in services_kept while adding the rest", () => {
    h = setupFakePhantom({});
    writeFileSync(
      join(dir, ".stack.toml"),
      '[stack]\nversion = "1"\n\n[services.resend]\nprovider = "resend"\nsecrets = ["CUSTOM_RESEND"]\n',
    );
    writeEnv(`OPENAI_API_KEY=${NEW_VALUE}\nRESEND_API_KEY=${NEW_VALUE}\n`);

    const r = stack(["import", "--json"], envWithHarness());
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report.services_added).toEqual(["openai"]);
    expect(report.services_kept).toEqual(["resend"]);
    const toml = readFileSync(join(dir, ".stack.toml"), "utf8");
    expect(toml).toContain("CUSTOM_RESEND");
    expect(toml).toContain("[services.openai]");
  });

  it("stores nothing yet still wires detected services when every value is empty", () => {
    h = setupFakePhantom({});
    writeEnv("OPENAI_API_KEY=\nRESEND_API_KEY=\n");

    const r = stack(["import", "--json"], envWithHarness());
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report.stored).toEqual([]);
    expect(report.skipped_empty.sort()).toEqual(["OPENAI_API_KEY", "RESEND_API_KEY"]);
    expect(report.services_added.sort()).toEqual(["openai", "resend"]);
    const toml = readFileSync(join(dir, ".stack.toml"), "utf8");
    expect(toml).toContain("[services.openai]");
    expect(toml).toContain("[services.resend]");
  });

  it("a mid-import add failure reports the error with what was already stored", () => {
    // Phantom where `add` refuses RESEND_API_KEY: a real failure, not the
    // create-only collision wording. OPENAI_API_KEY reaches the vault first.
    const bin = mkdtempSync(join(tmpdir(), "stack-import-fail-bin-"));
    const status =
      '{"schema_version":1,"initialized":true,"inspection":"metadata-only","managed_dotenv":{"inspected":false},"vault":{"inspected":false},"proxy":{"lifecycle_lock":"not-inspected","listener_authenticated":false},"issues":[]}';
    writeShimmedExecutable(
      bin,
      "phantom",
      `#!/usr/bin/env bash
if [ "$1" = "--version" ]; then echo "phantom 0.7.9"; exit 0; fi
if [ "$1" = "status" ] && [ "$2" = "--json" ]; then echo '${status}'; exit 0; fi
if [ "$1" = "list" ]; then echo '[]'; exit 0; fi
if [ "$1" = "add" ]; then
  if [ "$2" = "RESEND_API_KEY" ]; then echo "Error: upstream refused the write" >&2; exit 1; fi
  read -r _value
  exit 0
fi
exit 1
`,
    );

    writeEnv(`OPENAI_API_KEY=${NEW_VALUE}\nRESEND_API_KEY=${NEW_VALUE}\n`);
    const r = stack(["import", "--json"], {
      ...envNoPhantom(),
      PATH: prependPath(
        bin,
        prependPath(
          dirname(process.execPath),
          process.platform === "win32" ? (process.env.PATH ?? "") : "/usr/bin:/bin",
        ),
      ),
    });
    expect(r.code).toBe(1);
    const report = JSON.parse(r.stdout);
    expect(report.error).toContain("phantom add RESEND_API_KEY --stdin failed (exit 1)");
    expect(report.stored).toEqual(["OPENAI_API_KEY"]);
    // The failure stopped the run before .stack.toml was touched.
    expect(existsSync(join(dir, ".stack.toml"))).toBe(false);
    expect(r.stdout).not.toContain(NEW_VALUE);
  });
});
