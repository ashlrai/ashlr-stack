import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CLI_ENTRY, runCli, tmpDirs } from "./_cli.ts";

const newTmp = tmpDirs();

const mkTmp = () => newTmp("stack-swap-");

/** Write a minimal .stack.toml with `from` configured so swap validation passes. */
function seedConfig(dir: string, serviceName: string): void {
  const toml = `[project]
name = "test-project"
template = "custom"

[services.${serviceName}]
secrets = []
`;
  writeFileSync(join(dir, ".stack.toml"), toml);
}

// ─── dry-run tests ────────────────────────────────────────────────────────────

describe("stack swap --dryRun", () => {
  it("prints the plan and exits 0 for a known pair", () => {
    const dir = mkTmp();
    seedConfig(dir, "clerk");
    const { stdout, stderr, code } = runCli(["swap", "clerk", "auth0", "--dryRun"], dir);
    const out = stdout + stderr;
    expect(code).toBe(0);
    expect(out).toContain("Plan:");
    expect(out).toContain("auth0");
    expect(out).toContain("clerk");
    expect(out).toContain("dry-run");
  });

  it("prints alias info for supabase → neon", () => {
    const dir = mkTmp();
    seedConfig(dir, "supabase");
    const { stdout, stderr, code } = runCli(["swap", "supabase", "neon", "--dryRun"], dir);
    const out = stdout + stderr;
    expect(code).toBe(0);
    expect(out).toContain("DATABASE_URL");
    expect(out).toContain("SUPABASE_URL");
  });

  it("shows (none registered) alias note for a pair without aliases", () => {
    const dir = mkTmp();
    seedConfig(dir, "clerk");
    const { stdout, stderr } = runCli(["swap", "clerk", "auth0", "--dryRun"], dir);
    const out = stdout + stderr;
    // clerk→auth0 has no aliases, so the plan line should say none
    expect(out).toContain("none");
  });

  it("prints keepFrom note when --keepFrom is set", () => {
    const dir = mkTmp();
    seedConfig(dir, "clerk");
    const { stdout, stderr, code } = runCli(
      ["swap", "clerk", "auth0", "--dryRun", "--keepFrom"],
      dir,
    );
    const out = stdout + stderr;
    expect(code).toBe(0);
    expect(out).toContain("keepFrom");
  });
});

// ─── validation error tests ───────────────────────────────────────────────────

describe("stack swap — validation errors", () => {
  it("errors on unknown `from` provider", () => {
    const dir = mkTmp();
    seedConfig(dir, "clerk");
    const { stdout, stderr, code } = runCli(
      ["swap", "nonexistentprovider", "auth0", "--dryRun"],
      dir,
    );
    const out = stdout + stderr;
    expect(code).toBeGreaterThan(0);
    expect(out).toContain("nonexistentprovider");
  });

  it("errors on unknown `to` provider", () => {
    const dir = mkTmp();
    seedConfig(dir, "clerk");
    const { stdout, stderr, code } = runCli(["swap", "clerk", "fakeprovider999", "--dryRun"], dir);
    const out = stdout + stderr;
    expect(code).toBeGreaterThan(0);
    expect(out).toContain("fakeprovider999");
  });

  it("errors when from and to are in different categories", () => {
    const dir = mkTmp();
    seedConfig(dir, "clerk");
    // clerk = Auth, resend = Email
    const { stdout, stderr, code } = runCli(["swap", "clerk", "resend", "--dryRun"], dir);
    const out = stdout + stderr;
    expect(code).toBeGreaterThan(0);
    expect(out).toMatch(/Auth|Email|category/i);
  });

  it("errors when `from` is not in .stack.toml", () => {
    const dir = mkTmp();
    seedConfig(dir, "auth0"); // auth0 is configured, not clerk
    const { stdout, stderr, code } = runCli(["swap", "clerk", "auth0", "--dryRun"], dir);
    const out = stdout + stderr;
    expect(code).toBeGreaterThan(0);
    expect(out).toContain("clerk");
    expect(out).toMatch(/not configured|nothing to swap/i);
  });

  it("errors when no .stack.toml exists", () => {
    const dir = mkTmp();
    // no seedConfig call
    const { stdout, stderr, code } = runCli(["swap", "clerk", "auth0", "--dryRun"], dir);
    const out = stdout + stderr;
    expect(code).toBeGreaterThan(0);
    expect(out).toMatch(/\.stack\.toml|stack init/i);
  });
});

// ─── dry-run writes nothing (the run itself is covered by swap-run.test.ts) ────

describe("stack swap --dryRun writes nothing", () => {
  it("leaves .stack.toml byte-for-byte unchanged and creates no local file", () => {
    const dir = mkTmp();
    seedConfig(dir, "clerk");
    const before = readFileSync(join(dir, ".stack.toml"), "utf8");
    const { stdout, stderr, code } = runCli(["swap", "clerk", "auth0", "--dryRun"], dir);
    expect(code).toBe(0);
    expect(stdout + stderr).toContain("dry-run");
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toBe(before);
    expect(existsSync(join(dir, ".stack.local.toml"))).toBe(false);
  });
});

// ─── validation order (no Phantom on PATH) ────────────────────────────────────

describe("stack swap validates provider names before the Phantom preflight", () => {
  /** PATH holding only the bun binary's directory, so `phantom` is never found. */
  function runWithoutPhantom(args: string[], cwd: string) {
    const r = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
      encoding: "utf8",
      cwd,
      env: {
        ...process.env,
        PATH: dirname(process.execPath),
        HOME: cwd,
        NO_COLOR: "1",
        CI: "1",
        STACK_NO_TELEMETRY: "1",
      },
    });
    return { out: (r.stdout ?? "") + (r.stderr ?? ""), code: r.status ?? 0 };
  }

  it("reports an unknown `from` provider, not the install hint", () => {
    const dir = mkTmp();
    seedConfig(dir, "clerk");
    const { out, code } = runWithoutPhantom(["swap", "clerkk", "auth0"], dir);
    expect(code).toBe(1);
    expect(out).toContain('Unknown provider "clerkk". Did you mean `stack swap clerk auth0`?');
    expect(out).not.toContain("Phantom Secrets is not installed");
  });

  it("reports an unknown `to` provider, not the install hint", () => {
    const dir = mkTmp();
    seedConfig(dir, "clerk");
    const { out, code } = runWithoutPhantom(["swap", "clerk", "auth00"], dir);
    expect(code).toBe(1);
    expect(out).toContain('Unknown provider "auth00". Did you mean `stack swap clerk auth0`?');
    expect(out).not.toContain("Phantom Secrets is not installed");
  });

  it("still asks for Phantom once both names are valid", () => {
    const dir = mkTmp();
    seedConfig(dir, "clerk");
    const { out, code } = runWithoutPhantom(["swap", "clerk", "auth0"], dir);
    expect(code).toBe(1);
    expect(out).toContain("Phantom Secrets is not installed");
  });
});
