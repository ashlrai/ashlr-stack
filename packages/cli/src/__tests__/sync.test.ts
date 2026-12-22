import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli, tmpDirs } from "./_cli.ts";
import { writePhantomShim } from "./_phantom-shim.ts";

/**
 * `stack sync --platform <p>` pushes the vault to a deployment platform through
 * `phantom sync`. Contract pinned here:
 *   - an unknown platform is refused before Phantom is looked up;
 *   - a missing Phantom gets the install hint and nothing runs;
 *   - a platform with no `resource_id` in .stack.toml is refused before
 *     `phantom sync` runs, naming `stack add <platform>`;
 *   - otherwise exactly `phantom sync --platform <p> --project <resource_id>`
 *     runs, and success is reported only when it exits 0.
 */

setDefaultTimeout(30_000);

const newTmp = tmpDirs();

interface Fixture {
  project: string;
  calls: string;
  env: Record<string, string>;
}

/** A project dir and an isolated env whose PATH holds only a stub `phantom` (or none). */
function fixture(opts: { phantom?: boolean; syncExit?: number; toml?: string } = {}): Fixture {
  const project = newTmp("stack-sync-proj-");
  const home = newTmp("stack-sync-home-");
  const bin = join(home, "bin");
  mkdirSync(bin);
  const calls = join(home, "calls.log");
  if (opts.phantom !== false) {
    writePhantomShim(
      bin,
      `#!/bin/sh\necho "$@" >> '${calls}'\ncase "$1" in\n  --version) echo 0.7.9; exit 0;;\n  sync) exit ${opts.syncExit ?? 0};;\nesac\nexit 0\n`,
    );
  }
  if (opts.toml !== undefined) writeFileSync(join(project, ".stack.toml"), opts.toml);
  return {
    project,
    calls,
    env: {
      HOME: home,
      USERPROFILE: home,
      PATH: bin,
      STACK_REGISTRY_DIR: join(home, "registry"),
    },
  };
}

function callLog(f: Fixture): string[] {
  return existsSync(f.calls)
    ? readFileSync(f.calls, "utf8").trim().split("\n").filter(Boolean)
    : [];
}

const VERCEL_TOML = `[stack]
version = "1"
project_id = "stk_sync"

[services.vercel]
provider = "vercel"
resource_id = "prj_sync123"
secrets = []
`;

const sync = (f: Fixture, platform: string) =>
  runCli(["sync", "--platform", platform], f.project, f.env, { timeout: 20_000, fallbackCode: -1 });

describe("stack sync", () => {
  it("suggests the nearest platform for a typo", () => {
    const f = fixture({ phantom: false });
    const { stdout, stderr, code } = sync(f, "verce");
    expect(code).toBe(1);
    expect(stdout + stderr).toContain("Did you mean vercel?");
  });

  it("rejects an unsupported platform before looking for Phantom", () => {
    // No `phantom` on PATH: the platform error must come first.
    const f = fixture({ phantom: false });
    const { stdout, stderr, code } = sync(f, "heroku");
    const output = stdout + stderr;
    expect(code).toBe(1);
    expect(output).toContain('Unsupported platform "heroku"');
    expect(output).toContain("vercel, railway, fly");
    expect(output).not.toMatch(/phantom.*(not found|install)/i);
  });

  it("without Phantom: install hint, exit 1, nothing synced", () => {
    const f = fixture({ phantom: false, toml: VERCEL_TOML });
    const { stdout, stderr, code } = sync(f, "vercel");
    const output = stdout + stderr;
    expect(code).toBe(1);
    expect(output).toContain("Phantom Secrets is not installed");
    expect(output).not.toContain("Secrets synced");
  });

  it("refuses a platform with no project in .stack.toml and names `stack add`", () => {
    // vercel is in the stack, railway is not.
    const f = fixture({ toml: VERCEL_TOML });
    const { stdout, stderr, code } = sync(f, "railway");
    const output = stdout + stderr;
    expect(code).toBe(1);
    expect(output).toContain("No railway project in .stack.toml");
    expect(output).toContain("stack add railway");
    expect(output).not.toContain("Secrets synced");
    expect(callLog(f).filter((c) => c.startsWith("sync"))).toEqual([]);
  });

  it("refuses a service entry that has no resource_id", () => {
    const f = fixture({
      toml: `[stack]\nversion = "1"\nproject_id = "stk_sync"\n\n[services.fly]\nprovider = "fly"\nsecrets = []\n`,
    });
    const { stdout, stderr, code } = sync(f, "fly");
    expect(code).toBe(1);
    expect(stdout + stderr).toContain("No fly project in .stack.toml");
    expect(callLog(f).filter((c) => c.startsWith("sync"))).toEqual([]);
  });

  it("outside a project: exit 1 and no phantom sync", () => {
    const f = fixture();
    const { code, stdout, stderr } = sync(f, "vercel");
    expect(code).toBe(1);
    expect(stdout + stderr).not.toContain("Secrets synced");
    expect(callLog(f).filter((c) => c.startsWith("sync"))).toEqual([]);
  });

  it("runs `phantom sync` with the platform and the stack's resource_id", () => {
    const f = fixture({ toml: VERCEL_TOML });
    const { stdout, stderr, code } = sync(f, "vercel");
    expect(code).toBe(0);
    expect(stdout + stderr).toContain("Secrets synced to vercel.");
    expect(callLog(f).filter((c) => c.startsWith("sync"))).toEqual([
      "sync --platform vercel --project prj_sync123",
    ]);
  });

  it("finds a platform service named differently from its provider", () => {
    // `[services.web]` with `provider = "vercel"`: sync targets its resource.
    const f = fixture({
      toml: `[stack]\nversion = "1"\nproject_id = "stk_sync"\n\n[services.web]\nprovider = "vercel"\nresource_id = "prj_web456"\nsecrets = []\n`,
    });
    const { stdout, stderr, code } = sync(f, "vercel");
    expect(code).toBe(0);
    expect(stdout + stderr).toContain("Secrets synced to vercel.");
    expect(callLog(f).filter((c) => c.startsWith("sync"))).toEqual([
      "sync --platform vercel --project prj_web456",
    ]);
  });

  it("a failing `phantom sync` exits non-zero and does not claim success", () => {
    const f = fixture({ toml: VERCEL_TOML, syncExit: 3 });
    const { stdout, stderr, code } = sync(f, "vercel");
    const output = stdout + stderr;
    expect(code).not.toBe(0);
    expect(output).not.toContain("Secrets synced");
    // `phantom sync` inherits the terminal, so Stack has no captured detail:
    // the sentence ends cleanly before the next-step hint.
    expect(output).toContain(
      "phantom sync --platform vercel --project prj_sync123 failed (exit 3).",
    );
    expect(output).not.toMatch(/failed \(exit 3\):\s/);
    expect(output).toContain("stack doctor");
    expect(callLog(f).filter((c) => c.startsWith("sync"))).toHaveLength(1);
  });
});
