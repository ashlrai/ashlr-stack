import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PhantomNotInstalledError } from "@ashlr/stack-core/errors";
import { prependPath, writeShimmedExecutable } from "../../../core/src/__tests__/_harness.ts";
import { CLI_ENTRY, tmpDirs } from "./_cli.ts";

const tmp = tmpDirs();

/**
 * A bin dir with an optional fake `phantom`. Real Phantom Secrets (>= 0.7.3)
 * refuses `phantom remove` without an attached terminal and exits non-zero;
 * the fake does the same, except for names listed in `removable`.
 */
function binDir(phantom: { removable: string[] } | false): string {
  const dir = tmp("stack-remove-bin-");
  if (phantom) {
    const cases = phantom.removable.map((name) => `    ${name}) exit 0 ;;`);
    const script = [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo "phantom 0.7.9"; exit 0; fi',
      'if [ "$1" = "remove" ]; then',
      '  case "$2" in',
      ...cases,
      "    *) echo 'Error: removing a secret requires an attached terminal' >&2; exit 1 ;;",
      "  esac",
      "fi",
      "exit 1",
      "",
    ].join("\n");
    writeShimmedExecutable(dir, "phantom", script);
  }
  return dir;
}

function runRemove(cwd: string, args: string[], phantom: { removable: string[] } | false) {
  const result = spawnSync(process.execPath, [CLI_ENTRY, "remove", ...args], {
    encoding: "utf8",
    cwd,
    env: {
      PATH: prependPath(
        binDir(phantom),
        prependPath(
          dirname(process.execPath),
          process.platform === "win32" ? (process.env.PATH ?? "") : "/usr/bin:/bin",
        ),
      ),
      HOME: tmp("stack-remove-home-"),
      NO_COLOR: "1",
      CI: "1",
      STACK_NO_UPDATE_CHECK: "1",
      STACK_TELEMETRY: "0",
      DO_NOT_TRACK: "1",
    },
  });
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "", code: result.status };
}

const STACK_TOML = `[stack]
version = "1"

[services.supabase]
provider = "supabase"
secrets = ["SUPABASE_URL", "SUPABASE_ANON_KEY"]

[services.openai]
provider = "openai"
secrets = ["OPENAI_API_KEY"]

[[environments]]
name = "dev"
default = true
`;

function project(): string {
  const dir = tmp("stack-remove-proj-");
  writeFileSync(join(dir, ".stack.toml"), STACK_TOML);
  return dir;
}

describe("stack remove --json", () => {
  test("reports the secrets Phantom kept instead of a banner", () => {
    const dir = project();
    const r = runRemove(dir, ["supabase", "--json"], { removable: ["SUPABASE_URL"] });
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report).toEqual({
      schema: "ashlr.stack.remove/v1",
      mode: "one",
      removed: [
        {
          service: "supabase",
          secrets_removed: ["SUPABASE_URL"],
          secrets_kept: ["SUPABASE_ANON_KEY"],
          mcp_removed: null,
        },
      ],
      secrets_kept: ["SUPABASE_ANON_KEY"],
      upstream_kept: true,
      keep_remote: false,
    });
    const toml = readFileSync(join(dir, ".stack.toml"), "utf8");
    expect(toml).not.toContain("[services.supabase]");
    expect(toml).toContain("[services.openai]");
  });

  test("--all lists every service and every kept secret", () => {
    const dir = project();
    const r = runRemove(dir, ["--all", "--json"], { removable: [] });
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report.mode).toBe("all");
    expect(report.removed.map((s: { service: string }) => s.service).sort()).toEqual([
      "openai",
      "supabase",
    ]);
    expect(report.secrets_kept.sort()).toEqual([
      "OPENAI_API_KEY",
      "SUPABASE_ANON_KEY",
      "SUPABASE_URL",
    ]);
  });

  test("--allOrphans reports only the removed service and preserves detected services", () => {
    const dir = project();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ dependencies: { openai: "latest" } }),
    );
    const r = runRemove(dir, ["--allOrphans", "--keepRemote", "--json"], {
      removable: ["SUPABASE_URL", "SUPABASE_ANON_KEY"],
    });

    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      schema: "ashlr.stack.remove/v1",
      mode: "orphans",
      removed: [
        {
          service: "supabase",
          secrets_removed: ["SUPABASE_URL", "SUPABASE_ANON_KEY"],
          secrets_kept: [],
          mcp_removed: null,
        },
      ],
      secrets_kept: [],
      upstream_kept: true,
      keep_remote: true,
    });
    const toml = readFileSync(join(dir, ".stack.toml"), "utf8");
    expect(toml).not.toContain("[services.supabase]");
    expect(toml).toContain("[services.openai]");
  });

  test("--allOrphans keeps a renamed service whose provider is still used in source", () => {
    const dir = tmp("stack-remove-renamed-");
    writeFileSync(
      join(dir, ".stack.toml"),
      `[stack]
version = "1"

[services.db]
provider = "supabase"
secrets = ["SUPABASE_URL"]

[services.old]
provider = "openai"
secrets = ["OPENAI_API_KEY"]

[[environments]]
name = "dev"
default = true
`,
    );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ dependencies: { "@supabase/supabase-js": "latest" } }),
    );
    for (const args of [["--allOrphans", "--json"], ["--all-orphans"]]) {
      const r = runRemove(dir, args, { removable: ["OPENAI_API_KEY"] });
      expect(r.code).toBe(0);
      const toml = readFileSync(join(dir, ".stack.toml"), "utf8");
      expect(toml).toContain("[services.db]");
      expect(toml).not.toContain("[services.old]");
      if (args.includes("--json")) {
        expect(JSON.parse(r.stdout).removed.map((s: { service: string }) => s.service)).toEqual([
          "old",
        ]);
      }
      // restore the orphan for the second pass
      writeFileSync(
        join(dir, ".stack.toml"),
        `${toml}\n[services.old]\nprovider = "openai"\nsecrets = ["OPENAI_API_KEY"]\n`,
      );
    }
  });

  test("an unknown service is a JSON error naming the configured ones", () => {
    const dir = project();
    const r = runRemove(dir, ["nope", "--json"], { removable: [] });
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout)).toEqual({
      schema: "ashlr.stack.error/v1",
      error: "nope is not in this stack. Configured services: openai, supabase.",
    });
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toBe(STACK_TOML);
  });

  test("a case-mismatched service reports a suggestion without changing the stack", () => {
    const dir = project();
    const r = runRemove(dir, ["OpenAI", "--json"], false);

    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout)).toEqual({
      schema: "ashlr.stack.error/v1",
      error:
        "OpenAI is not in this stack. Did you mean openai? Configured services: openai, supabase.",
    });
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toBe(STACK_TOML);
  });

  test("missing Phantom is a JSON error and changes nothing", () => {
    const dir = project();
    const r = runRemove(dir, ["openai", "--json"], false);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout).error).toBe(new PhantomNotInstalledError().message);
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toBe(STACK_TOML);
  });

  test("no .stack.toml is a JSON error", () => {
    const dir = tmp("stack-remove-empty-");
    const r = runRemove(dir, ["openai", "--json"], { removable: [] });
    expect(r.code).toBe(1);
    expect(typeof JSON.parse(r.stdout).error).toBe("string");
    expect(existsSync(join(dir, ".stack.toml"))).toBe(false);
  });
});
