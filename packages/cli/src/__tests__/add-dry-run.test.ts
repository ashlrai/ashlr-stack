import { describe, expect, it } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli, tmpDirs } from "./_cli.ts";

const newTmp = tmpDirs();

function mkTmp(): string {
  const dir = newTmp("stack-add-");
  writeFileSync(join(dir, ".stack.toml"), '[project]\nname = "t"\ntemplate = "custom"\n');
  return dir;
}

/**
 * `add <provider> --dry-run` is the documented "safe, no-op" form. Regression
 * guard: citty 0.1.x silently dropped the kebab spelling (the arg key is
 * `dryRun`), so `--dry-run` fell through to the real provisioning flow —
 * `provider.login()` and live network/vault writes — instead of the preview.
 *
 * We use `supabase`: its `login()` throws SUPABASE_AUTH_REQUIRED, so if the
 * dry-run branch were skipped the failure is observable and never silently
 * provisions.
 */
describe("stack add --dry-run", () => {
  const PREVIEW = "dry-run complete — nothing written.";

  it("rejects an empty attachment ID before planning a create", () => {
    // Pass --use= rather than ["--use", ""] because Bun 1.2.0's spawnSync drops empty-string argv entries.
    const { stdout, stderr, code } = runCli(["add", "vercel", "--use=", "--dry-run"], mkTmp());
    expect(code).toBe(1);
    expect(stdout + stderr).toContain("Pass a resource ID with --use");
    expect(stdout + stderr).not.toContain("create a new upstream resource");
  });

  it("--dry-run (kebab, the documented form) prints the preview and writes nothing", () => {
    const dir = mkTmp();
    const { stdout, stderr, code } = runCli(["add", "supabase", "--dry-run"], dir);
    const out = stdout + stderr;
    expect(code).toBe(0);
    expect(out).toContain("(dry-run)");
    expect(out).toContain(PREVIEW);
    // The 5-step plan is described, not executed.
    expect(out).toContain("login");
    expect(out).toContain("provision");
    expect(out).toContain("persist");
    // The real login() never ran, so its auth error must not appear.
    expect(out).not.toContain("SUPABASE_STACK_CLIENT_ID");
  });

  it("--dryRun (camelCase) keeps working — no regression", () => {
    const dir = mkTmp();
    const { stdout, stderr, code } = runCli(["add", "supabase", "--dryRun"], dir);
    const out = stdout + stderr;
    expect(code).toBe(0);
    expect(out).toContain(PREVIEW);
    expect(out).not.toContain("SUPABASE_STACK_CLIENT_ID");
  });

  it("without the flag, the preview branch does NOT run (dry-run is opt-in)", () => {
    const dir = mkTmp();
    const { stdout, stderr } = runCli(["add", "supabase"], dir);
    const out = stdout + stderr;
    // The dry-run/preview branch never runs: no "(dry-run)" title, no preview
    // line. (We don't assert the specific downstream error — whether it fails at
    // the Phantom preflight or the OAuth guard depends on the environment, e.g.
    // whether Phantom is installed on the CI runner.)
    expect(out).not.toContain("(dry-run)");
    expect(out).not.toContain(PREVIEW);
  });
});

describe("stack add <unknown provider>", () => {
  it("outside a project, says the provider is unknown and names the close one", () => {
    const dir = newTmp("stack-add-noproj-");
    const { stdout, stderr, code } = runCli(["add", "supabse"], dir);
    const out = stdout + stderr;
    expect(code).toBe(1);
    expect(out).toContain('Unknown provider "supabse". Did you mean `stack add supabase`?');
    // A near match is the whole answer: no 15-line catalog above it.
    expect(out).not.toContain("Available providers");
    expect(out).not.toContain("No .stack.toml");
  });

  it("a prefix of one provider suggests it", () => {
    const { stdout, stderr, code } = runCli(["add", "verc"], mkTmp());
    expect(code).toBe(1);
    expect(stdout + stderr).toContain('Unknown provider "verc". Did you mean `stack add vercel`?');
  });

  it("a name with no close match names it and shows the command to run", () => {
    const { stdout, stderr, code } = runCli(["add", "zzzzzzzz"], mkTmp());
    expect(code).toBe(1);
    expect(stdout + stderr).toContain(
      'Unknown provider "zzzzzzzz". Pick a name from the list above and run `stack add <provider>`, for example `stack add supabase`.',
    );
    expect(stdout + stderr).toContain("Available providers");
  });

  it("a known provider outside a project still says to run stack init", () => {
    const dir = newTmp("stack-add-noproj-");
    const { stdout, stderr, code } = runCli(["add", "supabase"], dir);
    expect(code).toBe(1);
    // Names the path it looked at, so a wrong directory is visible.
    expect(stdout + stderr).toMatch(
      /No \.stack\.toml at \S+\.stack\.toml\. Run `stack init` first\./,
    );
  });
});
