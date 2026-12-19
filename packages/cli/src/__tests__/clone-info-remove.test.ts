import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { prependPath, writeShimmedExecutable } from "../../../core/src/__tests__/_harness.ts";
import { CLI_ENTRY, tmpDirs } from "./_cli.ts";

/**
 * Behavior contracts for the human (non-JSON) paths of `stack clone`,
 * `stack info` and `stack remove`. Each runs the real CLI in a subprocess
 * with a throwaway HOME and shimmed `git` / `phantom`, so nothing touches the
 * network or a real vault.
 */

const tmp = tmpDirs();

interface Shims {
  /** A fake `git clone` that creates the target (and a .stack.toml when `committed`). */
  git?: { committed: boolean };
  /** A fake `phantom`; `removable` secrets exit 0 on `remove`, the rest need a terminal. */
  phantom?: { removable: string[] };
}

function run(cwd: string, args: string[], shims: Shims = {}) {
  const bin = tmp("stack-cmd-bin-");
  if (shims.git) {
    const marker = shims.git.committed
      ? 'printf \'[stack]\\nversion = "1"\\n\' > "$target/.stack.toml"'
      : ":";
    writeShimmedExecutable(
      bin,
      "git",
      [
        "#!/bin/sh",
        'if [ "$1" = "clone" ]; then',
        '  shift; [ "$1" = "--" ] && shift',
        '  target="$2"; mkdir -p "$target"',
        `  ${marker}`,
        "  exit 0",
        "fi",
        "exit 1",
        "",
      ].join("\n"),
    );
  }
  if (shims.phantom) {
    const cases = shims.phantom.removable.map((n) => `    ${n}) exit 0 ;;`);
    writeShimmedExecutable(
      bin,
      "phantom",
      [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then echo "phantom 0.7.9"; exit 0; fi',
        'if [ "$1" = "remove" ]; then',
        '  case "$2" in',
        ...cases,
        "    *) echo 'requires an attached terminal' >&2; exit 1 ;;",
        "  esac",
        "fi",
        "exit 1",
        "",
      ].join("\n"),
    );
  }
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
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
      HOME: tmp("stack-cmd-home-"),
      NO_COLOR: "1",
      CI: "1",
      STACK_NO_UPDATE_CHECK: "1",
      STACK_TELEMETRY: "0",
      DO_NOT_TRACK: "1",
    },
    timeout: 60_000,
  });
  return {
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    code: result.status,
  };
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
  const dir = tmp("stack-cmd-proj-");
  writeFileSync(join(dir, ".stack.toml"), STACK_TOML);
  return dir;
}

describe("stack clone", () => {
  test.each([
    ["a local path", "/tmp/some/repo"],
    ["a file:// URL", "file:///tmp/repo"],
    ["an ext:: transport", "ext::sh -c 'touch pwned'"],
  ])("refuses %s before running git", (_label, url) => {
    const cwd = tmp("stack-clone-cwd-");
    const r = run(cwd, ["clone", url, "dest"], { git: { committed: false } });
    expect(r.code).toBe(1);
    expect(r.out).toContain("Refusing to clone");
    expect(existsSync(join(cwd, "dest"))).toBe(false);
  });

  test("refuses a target that climbs out of the working directory", () => {
    const cwd = tmp("stack-clone-cwd-");
    const r = run(cwd, ["clone", "https://github.com/owner/repo", "../escape"], {
      git: { committed: false },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain('cannot start with "-" or contain ".."');
    expect(existsSync(join(cwd, "..", "escape"))).toBe(false);
  });

  test("an option-shaped URL or target never reaches git", () => {
    const cwd = tmp("stack-clone-cwd-");
    for (const argv of [
      ["clone", "--upload-pack=touch pwned", "dest"],
      ["clone", "https://github.com/owner/repo", "-evil"],
    ]) {
      const r = run(cwd, argv, { git: { committed: false } });
      expect(r.code).toBe(1);
      expect(existsSync(join(cwd, "dest"))).toBe(false);
      expect(existsSync(join(cwd, "-evil"))).toBe(false);
    }
  });

  test("never clones over an existing directory", () => {
    const cwd = tmp("stack-clone-cwd-");
    const keep = join(cwd, "repo");
    run(cwd, ["clone", "https://github.com/owner/repo"], { git: { committed: false } });
    expect(existsSync(keep)).toBe(true);
    const r = run(cwd, ["clone", "https://github.com/owner/repo"], { git: { committed: false } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('"repo" already exists');
  });

  test("infers the directory from the URL and points a committed stack at doctor", () => {
    const cwd = tmp("stack-clone-cwd-");
    const r = run(cwd, ["clone", "git@github.com:owner/widget.git"], { git: { committed: true } });
    expect(r.code).toBe(0);
    expect(existsSync(join(cwd, "widget"))).toBe(true);
    expect(r.out).toContain("committed .stack.toml found");
    expect(r.out).toContain("stack doctor --fix");
    expect(r.out).toContain("Cloned to widget.");
  });

  test("scans an un-initialised checkout and says when nothing is detected", () => {
    const cwd = tmp("stack-clone-cwd-");
    const r = run(cwd, ["clone", "https://github.com/owner/repo.git", "mine"], {
      git: { committed: false },
    });
    expect(r.code).toBe(0);
    expect(existsSync(join(cwd, "mine"))).toBe(true);
    expect(r.out).toContain("No providers detected");
  });
});

describe("stack info", () => {
  test("names the configured services when the service is unknown", () => {
    const dir = project();
    const r = run(dir, ["info", "OpenAI"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      "OpenAI is not in this stack. Did you mean openai? Configured services: openai, supabase.",
    );
  });

  test("shows the service and marks secret presence unknown when Phantom is missing", () => {
    const dir = project();
    const r = run(dir, ["info", "supabase"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Supabase");
    expect(r.out).toContain("SUPABASE_URL");
    expect(r.out).toContain("SUPABASE_ANON_KEY");
    expect(r.out).toContain("unknown");
    expect(r.out).not.toContain("○");
  });
});

describe("stack remove (human output, no terminal)", () => {
  test("removes one service locally and lists the secrets Phantom kept", () => {
    const dir = project();
    const r = run(dir, ["remove", "supabase"], { phantom: { removable: ["SUPABASE_URL"] } });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Removed supabase locally (upstream resource kept).");
    expect(r.out).toContain("phantom remove SUPABASE_ANON_KEY");
    expect(r.out).not.toContain("phantom remove SUPABASE_URL");
    const toml = readFileSync(join(dir, ".stack.toml"), "utf8");
    expect(toml).not.toContain("[services.supabase]");
    expect(toml).toContain("[services.openai]");
  });

  test("an unknown service changes nothing and names the configured ones", () => {
    const dir = project();
    const r = run(dir, ["remove", "nope"], { phantom: { removable: [] } });
    expect(r.code).toBe(1);
    expect(r.out).toContain("nope is not in this stack. Configured services: openai, supabase.");
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toBe(STACK_TOML);
  });

  test("no service name and no --all is an error that changes nothing", () => {
    const dir = project();
    const r = run(dir, ["remove"], { phantom: { removable: [] } });
    expect(r.code).toBe(1);
    expect(r.out).toContain("Missing service name");
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toBe(STACK_TOML);
  });

  test("--all removes every service and reports the totals", () => {
    const dir = project();
    const r = run(dir, ["remove", "--all"], {
      phantom: { removable: ["OPENAI_API_KEY", "SUPABASE_URL"] },
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Removed 2 local service(s), 2 Phantom secret(s)");
    expect(r.out).toContain("phantom remove SUPABASE_ANON_KEY");
    const toml = readFileSync(join(dir, ".stack.toml"), "utf8");
    expect(toml).not.toContain("[services.");
  });

  test("without Phantom a secret-bearing removal fails and keeps the stack intact", () => {
    const dir = project();
    const r = run(dir, ["remove", "openai"]);
    expect(r.code).not.toBe(0);
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toBe(STACK_TOML);
  });
});

describe("stack remove --all-orphans (human output, no terminal)", () => {
  test("removes only services the source no longer uses", () => {
    const dir = project();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ dependencies: { openai: "latest" } }),
    );
    const r = run(dir, ["remove", "--all-orphans"], {
      phantom: { removable: ["SUPABASE_URL", "SUPABASE_ANON_KEY"] },
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Orphaned services (configured but not found in source)");
    expect(r.out).toContain("Removed 1 orphaned local service(s), 2 Phantom secret(s).");
    const toml = readFileSync(join(dir, ".stack.toml"), "utf8");
    expect(toml).not.toContain("[services.supabase]");
    expect(toml).toContain("[services.openai]");
  });

  test("changes nothing when every configured service is still used", () => {
    const dir = project();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ dependencies: { openai: "latest", "@supabase/supabase-js": "latest" } }),
    );
    const r = run(dir, ["remove", "--all-orphans"], { phantom: { removable: [] } });
    expect(r.code).toBe(0);
    expect(r.out).toContain("No orphans found");
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toBe(STACK_TOML);
  });

  test("outside a project it points at the project root instead of crashing", () => {
    const r = run(tmp("stack-cmd-empty-"), ["remove", "--all-orphans"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("No .stack.toml in the current directory");
  });
});
