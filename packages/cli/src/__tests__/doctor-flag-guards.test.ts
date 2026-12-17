import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Harness, setupFakePhantom } from "../../../core/src/__tests__/_harness.ts";
import { CLI_ENTRY } from "./_cli.ts";

/**
 * `stack doctor` mode-combination guards and the empty `--all` registry:
 * behavior that lives only in the command's own run(), not in the doctor-*
 * libraries the other suites cover.
 *
 *   - `--repos` is exclusive: any other mode flag is a usage error naming the
 *     rule, exit 1, in both the human (stderr) and `--json` (stdout envelope)
 *     forms. Nothing may run first.
 *   - `--install` and `--apply` work only inside `--ecosystem`; elsewhere they
 *     are usage errors that name a working invocation.
 *   - `--all` with no registered projects is not "healthy" and not a failure:
 *     it says there is nothing to check and points at `stack providers`.
 *   - A project without Phantom is a precondition failure naming the install
 *     command, in both output forms.
 */

// Subprocess CLI tests can exceed Bun's 5s default under CI or host contention.
setDefaultTimeout(30_000);

let dir: string;
let home: string;
let registry: string;
let h: Harness | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stack-doctor-guards-"));
  home = mkdtempSync(join(tmpdir(), "stack-doctor-guards-home-"));
  registry = mkdtempSync(join(tmpdir(), "stack-doctor-guards-reg-"));
});

afterEach(() => {
  h?.cleanup();
  h = undefined;
  for (const path of [dir, home, registry]) rmSync(path, { recursive: true, force: true });
});

/** PATH without Phantom: the running bun plus the POSIX toolchain only. */
function envNoPhantom(): NodeJS.ProcessEnv {
  return {
    PATH: `${dirname(process.execPath)}${process.platform === "win32" ? ";" : ":"}/usr/bin:/bin`,
    HOME: home,
    STACK_REGISTRY_DIR: registry,
    NO_COLOR: "1",
    CI: "1",
    STACK_NO_UPDATE_CHECK: "1",
    STACK_TELEMETRY: "0",
    DO_NOT_TRACK: "1",
  };
}

function doctor(args: string[], env: NodeJS.ProcessEnv = envNoPhantom()) {
  const result = spawnSync(process.execPath, [CLI_ENTRY, "doctor", ...args], {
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

const COMBINING_FLAGS = ["--fix", "--ecosystem", "--all", "--reconcile", "--install", "--apply"];

describe("stack doctor --repos exclusivity", () => {
  for (const flag of COMBINING_FLAGS) {
    it(`refuses --repos ${flag} before anything runs`, () => {
      const r = doctor(["--repos", flag]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("[stack doctor] --repos may only be combined with --json");
      expect(r.stdout).toBe("");
    });

    it(`refuses --repos ${flag} --json as a typed error envelope`, () => {
      const r = doctor(["--repos", flag, "--json"]);
      expect(r.code).toBe(1);
      const report = JSON.parse(r.stdout);
      expect(report).toMatchObject({
        error: "--repos may only be combined with --json",
        kind: "ashlr.doctor",
        schema: "ashlr.stack.doctor/v1",
        schema_version: 1,
        tool: "ashlr-stack",
        status: "fail",
        native_status: "error",
      });
      expect(report.checks).toEqual([
        {
          id: "stack-doctor",
          status: "fail",
          summary: "--repos may only be combined with --json",
        },
      ]);
    });
  }
});

describe("stack doctor --install without --ecosystem", () => {
  const message =
    "--install works with --ecosystem and without --fix (e.g. stack doctor --ecosystem --install)";

  it("is a usage error that names a working invocation", () => {
    const r = doctor(["--install"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`[stack doctor] ${message}`);
    expect(r.stdout).toBe("");
  });

  it("--json carries the same refusal as an envelope", () => {
    const r = doctor(["--install", "--json"]);
    expect(r.code).toBe(1);
    const report = JSON.parse(r.stdout);
    expect(report.error).toBe(message);
    expect(report.kind).toBe("ashlr.doctor");
    expect(report.status).toBe("fail");
  });

  it("--install with a tool list is still refused without --ecosystem", () => {
    const r = doctor(["--install", "locus"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(message);
  });
});

describe("stack doctor --all over an empty registry", () => {
  it("says there is nothing to check and points at stack providers", () => {
    h = setupFakePhantom({});
    const r = doctor(["--all"], { ...process.env, NO_COLOR: "1", CI: "1" });
    expect(r.code).toBe(0);
    expect(r.out).toContain("No registered projects yet.");
    expect(r.out).toContain("Run `stack providers`.");
    expect(r.out).not.toContain("All services healthy");
  });

  it("--json emits an empty reports array with the providers next step", () => {
    h = setupFakePhantom({});
    const r = doctor(["--all", "--json"], { ...process.env, NO_COLOR: "1", CI: "1" });
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report.reports).toEqual([]);
    expect(report.next_step).toEqual({
      summary: "Choose a service to add.",
      command: "stack providers",
    });
    expect(report.checks).toEqual([expect.objectContaining({ id: "no-services", status: "warn" })]);
  });

  it("runs every registered project, not just the working directory", () => {
    h = setupFakePhantom({});
    // Two real registered projects: the registry entry only survives pruning
    // when its .stack.toml exists.
    const projects: string[] = [];
    for (const name of ["one", "two"]) {
      const project = join(dir, name);
      mkdirSync(project, { recursive: true });
      writeFileSync(
        join(project, ".stack.toml"),
        `[stack]\nversion = "1"\n\n[services.openai]\nprovider = "openai"\nsecrets = ["OPENAI_API_KEY"]\n`,
      );
      projects.push(project);
    }
    writeFileSync(
      join(process.env.STACK_REGISTRY_DIR as string, "projects.json"),
      JSON.stringify({
        version: "1",
        projects: projects.map((path, i) => ({
          path,
          name: `proj-${i + 1}`,
          project_id: `stk_test0${i + 1}`,
          services: ["openai"],
          last_seen: "2026-12-01T00:00:00.000Z",
        })),
      }),
    );

    const r = doctor(["--all", "--json"], { ...process.env, NO_COLOR: "1", CI: "1" });
    const report = JSON.parse(r.stdout);
    expect(r.code).toBe(1); // empty vault: each project's secret is missing
    expect(report.reports).toHaveLength(2);
    expect(report.reports.map((p: { project: string }) => p.project)).toEqual(["proj-1", "proj-2"]);
    for (const p of report.reports) {
      expect(p.services).toEqual([expect.objectContaining({ name: "openai", status: "error" })]);
    }
  });
});

describe("stack doctor without Phantom", () => {
  const STACK_TOML = `[stack]
version = "1"

[services.openai]
provider = "openai"
secrets = ["OPENAI_API_KEY"]
`;

  it("human form names the install command instead of reporting healthy", () => {
    writeFileSync(join(dir, ".stack.toml"), STACK_TOML);
    const r = doctor([]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Phantom is not installed");
    expect(r.out).toContain("brew install ashlrai/phantom/phantom");
    expect(r.out).not.toContain("All services healthy");
  });

  it("--json fails with the install next step", () => {
    writeFileSync(join(dir, ".stack.toml"), STACK_TOML);
    const r = doctor(["--json"]);
    expect(r.code).toBe(1);
    const report = JSON.parse(r.stdout);
    expect(report).toMatchObject({
      kind: "ashlr.doctor",
      schema: "ashlr.stack.doctor/v1",
      status: "fail",
      native_status: "error",
      next_step: {
        summary: "Install Phantom for secret storage.",
        command: "brew install ashlrai/phantom/phantom",
      },
    });
    expect(report.error).toContain("Phantom is not installed");
    expect(report.reports).toBeUndefined();
  });
});
