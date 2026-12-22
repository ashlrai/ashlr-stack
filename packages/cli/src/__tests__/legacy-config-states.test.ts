import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { prependPath, writeShimmedExecutable } from "../../../core/src/__tests__/_harness.ts";
import { CLI_ENTRY, runCli, tmpDirs } from "./_cli.ts";

const tmp = tmpDirs();

/** One combined `.stack.toml` as written before the shape/instance split. */
const LEGACY = `[stack]
version = "1"
project_id = "stk_legacy"

[services.supabase]
provider = "supabase"
secrets = ["SUPABASE_URL"]
resource_id = "abc-ref"
region = "us-east-1"
created_at = "2026-01-01T00:00:00Z"
created_by = "old-dev"

[services.openai]
provider = "openai"
secrets = ["OPENAI_API_KEY"]
created_at = "2026-01-02T00:00:00Z"
`;

/** Only the machine-local half survives (a teammate deleted the shape file). */
const LOCAL_ONLY = `[stack]
project_id = "stk_local_only"

[services.supabase]
resource_id = "abc-ref"
`;

function run(cwd: string, args: string[], removable: string[] = []) {
  const bin = tmp("stack-legacy-bin-");
  const cases = removable.map((n) => `    ${n}) exit 0 ;;`);
  writeShimmedExecutable(
    bin,
    "phantom",
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo "phantom 0.7.9"; exit 0; fi',
      'if [ "$1" = "remove" ]; then',
      '  case "$2" in',
      ...cases,
      "    *) exit 1 ;;",
      "  esac",
      "fi",
      "exit 1",
      "",
    ].join("\n"),
  );
  const r = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    encoding: "utf8",
    cwd,
    env: {
      PATH: prependPath(
        bin,
        prependPath(
          dirname(process.execPath),
          process.platform === "win32" ? (process.env.PATH ?? "") : "/usr/bin:/bin",
        ),
      ),
      HOME: tmp("stack-legacy-home-"),
      NO_COLOR: "1",
      CI: "1",
      STACK_NO_UPDATE_CHECK: "1",
      STACK_TELEMETRY: "0",
      DO_NOT_TRACK: "1",
    },
  });
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", code: r.status };
}

describe("legacy combined .stack.toml", () => {
  test("list shows the instance fields that live in the combined file", () => {
    const dir = tmp("stack-legacy-");
    writeFileSync(join(dir, ".stack.toml"), LEGACY);
    const { stdout, code } = runCli(["list", "--json"], dir);
    expect(code).toBe(0);
    const out = JSON.parse(stdout) as {
      project_id: string;
      services: { name: string; resource_id: string | null; region: string | null }[];
    };
    expect(out.project_id).toBe("stk_legacy");
    const sb = out.services.find((s) => s.name === "supabase");
    expect(sb?.resource_id).toBe("abc-ref");
    expect(sb?.region).toBe("us-east-1");
  });

  test("removing one service migrates to the split format without losing the other's instance data", () => {
    const dir = tmp("stack-legacy-");
    writeFileSync(join(dir, ".stack.toml"), LEGACY);
    const { code } = run(dir, ["remove", "openai"], ["OPENAI_API_KEY"]);
    expect(code).toBe(0);

    const shape = parseToml(readFileSync(join(dir, ".stack.toml"), "utf-8")) as {
      stack: Record<string, unknown>;
      services: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(shape.services)).toEqual(["supabase"]);
    // Shape file is committed: no per-machine ids may remain in it.
    expect(shape.stack.project_id).toBeUndefined();
    expect(shape.services.supabase.resource_id).toBeUndefined();
    expect(shape.services.supabase.created_by).toBeUndefined();

    const local = parseToml(readFileSync(join(dir, ".stack.local.toml"), "utf-8")) as {
      stack: { project_id: string };
      services: Record<string, Record<string, unknown>>;
    };
    expect(local.stack.project_id).toBe("stk_legacy");
    expect(local.services.supabase.resource_id).toBe("abc-ref");
    expect(local.services.supabase.region).toBe("us-east-1");

    // The next command reads the migrated pair as the same project.
    const again = JSON.parse(runCli(["list", "--json"], dir).stdout) as {
      project_id: string;
      services: { name: string; resource_id: string | null }[];
    };
    expect(again.project_id).toBe("stk_legacy");
    expect(again.services.map((s) => [s.name, s.resource_id])).toEqual([["supabase", "abc-ref"]]);
  });
});

describe("only .stack.local.toml (no shape file)", () => {
  for (const args of [
    ["list"],
    ["info", "supabase"],
    ["doctor"],
    ["remove", "supabase"],
    ["swap", "supabase", "neon", "--dryRun"],
  ]) {
    test(`stack ${args.join(" ")} points at \`stack init\` and writes nothing`, () => {
      const dir = tmp("stack-localonly-");
      writeFileSync(join(dir, ".stack.local.toml"), LOCAL_ONLY);
      const { stdout, stderr, code } = runCli(args, dir);
      expect(code).toBe(1);
      expect(stdout + stderr).toContain("stack init");
      expect(readdirSync(dir).sort()).toEqual([".stack.local.toml"]);
      expect(readFileSync(join(dir, ".stack.local.toml"), "utf-8")).toBe(LOCAL_ONLY);
    });
  }

  test("status reports the shape file as missing instead of failing", () => {
    const dir = tmp("stack-localonly-");
    writeFileSync(join(dir, ".stack.local.toml"), LOCAL_ONLY);
    const { stdout, code } = runCli(["status"], dir);
    expect(code).toBe(0);
    expect(stdout).toContain("missing");
    expect(existsSync(join(dir, ".stack.toml"))).toBe(false);
  });
});
