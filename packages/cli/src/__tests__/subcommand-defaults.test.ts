import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli as spawnCli } from "./_cli.ts";

function runCli(args: string[], opts: { stackToml?: string } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "stack-subdefault-"));
  try {
    if (opts.stackToml) writeFileSync(join(cwd, ".stack.toml"), opts.stackToml);
    // HOME points at the temp dir so project/telemetry state is empty.
    return spawnCli(args, cwd, { HOME: cwd, STACK_NO_TELEMETRY: "1" });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe("bare group commands run their default subcommand", () => {
  test("`stack templates` lists templates", () => {
    const r = runCli(["templates"]);
    expect(r.code).toBe(0);
    expect(r.stdout + r.stderr).not.toContain("No command specified");
    expect(r.stdout).toContain("nextjs-supabase-posthog");
  });

  test("`stack templates list` still lists once", () => {
    const r = runCli(["templates", "list"]);
    expect(r.code).toBe(0);
    expect(r.stdout.split("nextjs-supabase-posthog").length - 1).toBe(1);
  });

  test("`stack env` runs `stack env show`", () => {
    // May exit non-zero (no Phantom / no .stack.toml here); what matters is
    // that it dispatched to `show` instead of citty's "No command specified".
    const r = runCli(["env"]);
    expect(r.stdout + r.stderr).not.toContain("No command specified");
    expect(r.stdout).toContain("stack env show (dev)");
  });

  test("`stack projects` runs `stack projects list`", () => {
    const r = runCli(["projects"]);
    expect(r.code).toBe(0);
    expect(r.stdout + r.stderr).not.toContain("No command specified");
    expect(r.stdout).toContain("No projects registered yet");
  });

  test("`stack telemetry` runs `stack telemetry status`", () => {
    const r = runCli(["telemetry"]);
    expect(r.code).toBe(0);
    expect(r.stdout + r.stderr).not.toContain("No command specified");
    expect(r.stdout).toContain("stack telemetry status");
  });
});

describe("stack add with an unknown provider", () => {
  test("names the unknown provider before any Phantom preflight", () => {
    const r = runCli(["add", "definitely-not-a-provider"], {
      stackToml: '[stack]\nversion = "1"\n',
    });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("Unknown provider");
    expect(r.stdout).not.toContain("Phantom Secrets is not installed");
  });
});
