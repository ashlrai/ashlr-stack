import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Harness, setupFakePhantom } from "../../../core/src/__tests__/_harness.ts";
import { CLI_ENTRY } from "./_cli.ts";

/** `stack import` (human output): what a user sees and what lands on disk. */

const NEW_VALUE = "sk-test-new-not-real";
const STORED_VALUE = "sk-test-stored-not-real";

let h: Harness;
let dir: string;

beforeEach(() => {
  h = setupFakePhantom({ OPENAI_API_KEY: STORED_VALUE }, { initialized: true });
  dir = mkdtempSync(join(tmpdir(), "stack-import-human-"));
});

afterEach(() => {
  h.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

function stack(args: string[]): { code: number | null; out: string } {
  const r = spawnSync("bun", [CLI_ENTRY, ...args], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, NO_COLOR: "1", CI: "1", STACK_NO_UPDATE_CHECK: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

const vault = (): Record<string, string> => JSON.parse(readFileSync(h.vaultPath, "utf8"));
const writeEnv = (text: string, name = ".env") => writeFileSync(join(dir, name), text);

describe("stack import", () => {
  it("stores new secrets, wires detected providers and never prints a value", () => {
    writeEnv(`RESEND_API_KEY=${NEW_VALUE}\nMY_APP_FLAG=${NEW_VALUE}x\n`);
    const { code, out } = stack(["import"]);
    expect(code).toBe(0);
    expect(out).toContain("2 env vars");
    expect(out).toContain("1 providers detected");
    expect(out).toContain("1 unattributed");
    expect(out).toContain("Imported 2 secret(s); wired 1 service(s)");
    expect(out).not.toContain(NEW_VALUE);
    expect(vault()).toEqual({
      OPENAI_API_KEY: STORED_VALUE,
      RESEND_API_KEY: NEW_VALUE,
      MY_APP_FLAG: `${NEW_VALUE}x`,
    });
    const toml = readFileSync(join(dir, ".stack.toml"), "utf8");
    expect(toml).toContain("resend");
    expect(toml).toContain("RESEND_API_KEY");
    expect(toml).not.toContain(NEW_VALUE);
  });

  it("leaves a name already in Phantom unchanged, says so, and still imports the rest", () => {
    writeEnv(`OPENAI_API_KEY=${NEW_VALUE}\nRESEND_API_KEY=${NEW_VALUE}\n`);
    const { code, out } = stack(["import"]);
    expect(code).toBe(0);
    expect(out).toContain("Already in Phantom, left unchanged: OPENAI_API_KEY");
    expect(out).toContain("Imported 1 secret(s); wired 2 service(s)");
    expect(vault().OPENAI_API_KEY).toBe(STORED_VALUE);
    expect(vault().RESEND_API_KEY).toBe(NEW_VALUE);
  });

  it("does not store empty values", () => {
    writeEnv(`RESEND_API_KEY=\nMY_APP_FLAG=${NEW_VALUE}\n`);
    const { code, out } = stack(["import"]);
    expect(code).toBe(0);
    expect(out).toContain("Imported 1 secret(s)");
    expect(Object.keys(vault())).not.toContain("RESEND_API_KEY");
  });

  it("an existing service entry is not clobbered", () => {
    const original = '[services.resend]\nprovider = "resend"\nsecrets = ["CUSTOM_RESEND"]\n';
    writeFileSync(join(dir, ".stack.toml"), original);
    writeEnv(`RESEND_API_KEY=${NEW_VALUE}\n`);
    const { code } = stack(["import"]);
    expect(code).toBe(0);
    const toml = readFileSync(join(dir, ".stack.toml"), "utf8");
    expect(toml).toContain("CUSTOM_RESEND");
    expect(toml).not.toContain("RESEND_API_KEY");
  });

  it("a provider already used by a differently named service gets no second entry", () => {
    const original = '[services.mail]\nprovider = "resend"\nsecrets = ["RESEND_API_KEY"]\n';
    writeFileSync(join(dir, ".stack.toml"), original);
    writeEnv(`RESEND_API_KEY=${NEW_VALUE}\n`);
    const { code } = stack(["import"]);
    expect(code).toBe(0);
    expect(vault().RESEND_API_KEY).toBe(NEW_VALUE);
    const toml = readFileSync(join(dir, ".stack.toml"), "utf8");
    expect(toml).toContain("[services.mail]");
    expect(toml).not.toContain("[services.resend]");
  });

  it("--dryRun previews detection and writes nothing", () => {
    writeEnv(`RESEND_API_KEY=${NEW_VALUE}\n`);
    const { code, out } = stack(["import", "--dryRun"]);
    expect(code).toBe(0);
    expect(out).toContain("dry-run: nothing written");
    expect(out).toContain("resend");
    expect(vault()).toEqual({ OPENAI_API_KEY: STORED_VALUE });
    expect(existsSync(join(dir, ".stack.toml"))).toBe(false);
    expect(h.callsTo("add")).toEqual([]);
  });

  it("a comments-only file has nothing to import and writes nothing", () => {
    writeEnv("# just a comment\n\n");
    const { code, out } = stack(["import"]);
    expect(code).toBe(0);
    expect(out).toContain(".env: nothing to import.");
    expect(existsSync(join(dir, ".stack.toml"))).toBe(false);
    expect(h.callsTo("add")).toEqual([]);
  });

  it("--from reads another file and a missing one names the fix", () => {
    writeEnv(`RESEND_API_KEY=${NEW_VALUE}\n`, ".env.local");
    expect(stack(["import", "--from", ".env.local", "--dryRun"]).out).toContain("resend");

    const missing = stack(["import", "--from", "nope.env"]);
    expect(missing.code).toBe(1);
    expect(missing.out).toContain("nope.env not found");
    expect(missing.out).toContain("stack import --from .env.local");
  });

  it("a directory passed to --from is explained, not a bare EISDIR", () => {
    mkdirSync(join(dir, "envdir"));
    const { code, out } = stack(["import", "--from", "envdir"]);
    expect(code).toBe(1);
    expect(out).toContain("Cannot read");
    expect(out).not.toContain("EISDIR:");
  });
});
