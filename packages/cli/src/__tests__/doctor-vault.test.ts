import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Harness, setupFakePhantom } from "../../../core/src/__tests__/_harness.ts";
import { CLI_ENTRY } from "./_cli.ts";

/**
 * `stack doctor` against Phantom Secrets 0.7.9 semantics: `reveal` refuses
 * without an attached terminal, so a healthcheck can never read a stored
 * token. A stored token must read as `unchecked` (stored, not verified), and
 * only a token absent from `phantom list --json` may read as missing.
 *
 * The fake phantom (see `_harness.ts`) mirrors the real 0.7.9 refusal; the
 * real binary is covered by `phantom-contract.test.ts`.
 */

// Subprocess CLI tests against the fake Phantom harness can exceed Bun's 5s default under load.
setDefaultTimeout(30_000);

let h: Harness | undefined;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stack-doctor-vault-"));
});

afterEach(() => {
  h?.cleanup();
  h = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function writeProject(services: Record<string, string[]>): void {
  const entries = Object.entries(services)
    .map(
      ([name, secrets]) =>
        `[services.${name}]\nprovider = "${name}"\nresource_id = "prj_test"\nsecrets = ${JSON.stringify(secrets)}\n`,
    )
    .join("\n");
  writeFileSync(
    join(dir, ".stack.toml"),
    `[stack]\nversion = "1"\n\n${entries}\n[[environments]]\nname = "dev"\ndefault = true\n`,
  );
  writeFileSync(join(dir, ".stack.local.toml"), `[stack]\nproject_id = "stk_test01"\n`);
}

function doctorJson(): {
  code: number;
  services: Array<{ name: string; status: string; detail?: string }>;
} {
  const result = spawnSync("bun", [CLI_ENTRY, "doctor", "--json"], {
    encoding: "utf8",
    cwd: dir,
    env: { ...process.env, NO_COLOR: "1", CI: "1" },
  });
  const parsed = JSON.parse(result.stdout) as {
    reports: Array<{ services: Array<{ name: string; status: string; detail?: string }> }>;
  };
  return { code: result.status ?? 0, services: parsed.reports[0]?.services ?? [] };
}

describe("stack doctor with Phantom Secrets 0.7.9", () => {
  it("reports a stored but unrevealable token as unchecked and passes", () => {
    h = setupFakePhantom({ VERCEL_TOKEN: "vercel-token-value", OPENAI_API_KEY: "sk-test" });
    writeProject({ vercel: ["VERCEL_TOKEN"], openai: ["OPENAI_API_KEY"] });

    const { code, services } = doctorJson();

    expect(services.map((s) => s.status)).toEqual(["unchecked", "unchecked"]);
    expect(services[0]?.detail).toContain("VERCEL_TOKEN stored in Phantom");
    expect(services[1]?.detail).toContain("OPENAI_API_KEY stored in Phantom");
    expect(services.some((s) => /missing from vault/.test(s.detail ?? ""))).toBe(false);
    expect(code).toBe(0);
    // Never tried to read a value any way other than the refused reveal.
    expect(
      h
        .callsTo("reveal")
        .map((c) => c.args[0])
        .sort(),
    ).toEqual(["OPENAI_API_KEY", "VERCEL_TOKEN"]);
    const human = spawnSync("bun", [CLI_ENTRY, "doctor"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1", CI: "1" },
    });
    expect(human.status).toBe(0);
    expect(human.stdout).toContain("Next step: Check stored credentials in your terminal.");
    expect(human.stdout).toContain("Run `phantom validate --check-all`.");
    expect(human.stdout).not.toContain("All services healthy");
  });

  it("reads the vault once, with no separate --version probe", () => {
    h = setupFakePhantom({ OPENAI_API_KEY: "sk-test" });
    writeProject({ openai: ["OPENAI_API_KEY"] });

    doctorJson();

    expect(h.callsTo("list")).toHaveLength(1);
    expect(h.callsTo("--version")).toHaveLength(0);
  });

  it("still reports a token absent from the vault as missing and fails", () => {
    h = setupFakePhantom({ OPENAI_API_KEY: "sk-test" });
    writeProject({ vercel: ["VERCEL_TOKEN"], openai: ["OPENAI_API_KEY"] });

    const { code, services } = doctorJson();

    expect(services[0]).toMatchObject({
      name: "vercel",
      status: "error",
      detail: "VERCEL_TOKEN missing from vault",
    });
    expect(services[1]?.status).toBe("unchecked");
    expect(code).toBe(1);
  });
});

describe("stack doctor without a .stack.toml", () => {
  function doctor(args: string[]): { code: number; stdout: string; stderr: string } {
    const result = spawnSync("bun", [CLI_ENTRY, "doctor", ...args], {
      encoding: "utf8",
      cwd: dir,
      env: { ...process.env, NO_COLOR: "1", CI: "1" },
    });
    return { code: result.status ?? 0, stdout: result.stdout, stderr: result.stderr };
  }

  it("fails with the `stack init` hint instead of reporting healthy", () => {
    h = setupFakePhantom();
    const { code, stdout, stderr } = doctor([]);
    const out = stdout + stderr;
    expect(out).toContain("No .stack.toml");
    expect(out).toContain("Run `stack init` first.");
    expect(out).not.toContain("All services healthy");
    expect(code).toBe(1);
  });

  it("--json emits an error object and exits 1", () => {
    h = setupFakePhantom();
    const { code, stdout } = doctor(["--json"]);
    const parsed = JSON.parse(stdout) as { error?: string; reports?: unknown };
    expect(parsed.error).toContain("No .stack.toml");
    expect(parsed.error).toContain("Run `stack init` first.");
    expect(parsed.reports).toBeUndefined();
    expect(code).toBe(1);
  });
});

// `stack doctor --fix` re-runs setup against the recorded resource. When it
// cannot repair what failed, the next step must not send the user back to it.
describe("stack doctor names a fix that can work", () => {
  function doctor(args: string[]): { code: number; out: string } {
    const result = spawnSync("bun", [CLI_ENTRY, "doctor", ...args], {
      encoding: "utf8",
      cwd: dir,
      env: { ...process.env, NO_COLOR: "1", CI: "1" },
    });
    return { code: result.status ?? 0, out: result.stdout + result.stderr };
  }
  const nextStep = (out: string) => /Next step: .*/.exec(out)?.[0];

  it("an unreadable config is not a failed service, and --fix is not suggested", () => {
    h = setupFakePhantom();
    writeFileSync(join(dir, ".stack.toml"), "[stack\n");

    const human = doctor([]);
    expect(human.code).toBe(1);
    expect(human.out).toContain("is not valid TOML at line 1");
    expect(nextStep(human.out)).toBe(
      "Next step: Apply the fix named on each failed check, then check again. Run `stack doctor`.",
    );
    expect(human.out).toContain("The project config could not be read; see the red lines above.");
    expect(human.out).not.toContain("service failed");

    const json = JSON.parse(doctor(["--json"]).out) as { next_step: { command: string } };
    expect(json.next_step.command).toBe("stack doctor");
  });

  it("a service with no recorded resource gets the attach command, not a --fix loop", () => {
    h = setupFakePhantom();
    // A fresh clone: the committed shape, no `.stack.local.toml` instance data.
    writeFileSync(
      join(dir, ".stack.toml"),
      '[stack]\nversion = "1"\n\n[services.supabase]\nprovider = "supabase"\nsecrets = ["SUPABASE_URL"]\n',
    );

    const plain = doctor([]);
    expect(plain.code).toBe(1);
    expect(plain.out).toContain(
      "supabase: no resource id recorded on this machine. Attach the existing resource with `stack add supabase --use <project-ref>`.",
    );
    expect(nextStep(plain.out)).toContain("Run `stack doctor`.");

    const fixed = doctor(["--fix"]);
    expect(fixed.code).toBe(1);
    expect(fixed.out).toContain(
      "supabase: skipped — no resource id is recorded on this machine, so there is nothing to re-wire. Attach the existing resource with `stack add supabase --use <id>`, or run `stack remove supabase` then `stack add supabase` to create a new one.",
    );
    expect(fixed.out).not.toContain("already in this stack");
    expect(fixed.out).not.toContain("doctor --fix");
  });

  it("--fix --json says on stderr that nothing was remediated, and keeps stdout pure JSON", () => {
    h = setupFakePhantom();
    writeProject({ vercel: ["VERCEL_TOKEN"] });

    const result = spawnSync("bun", [CLI_ENTRY, "doctor", "--fix", "--json"], {
      encoding: "utf8",
      cwd: dir,
      env: { ...process.env, NO_COLOR: "1", CI: "1" },
    });
    expect(result.status).toBe(1);
    expect(() => JSON.parse(result.stdout)).not.toThrow();
    expect(result.stderr).toContain("--fix does not run with --json");
    expect(result.stderr).toContain("Re-run `stack doctor --fix` without --json.");
  });

  it("still points at --fix when a recorded resource can be re-wired, but not after --fix ran", () => {
    h = setupFakePhantom();
    writeProject({ vercel: ["VERCEL_TOKEN"] });

    expect(nextStep(doctor([]).out)).toBe(
      "Next step: Try repairing the failed services. Run `stack doctor --fix`.",
    );
    const json = JSON.parse(doctor(["--json"]).out) as { next_step: { command: string } };
    expect(json.next_step.command).toBe("stack doctor --fix");

    const fixed = doctor(["--fix"]);
    expect(fixed.out).toContain("Attempting remediation");
    expect(nextStep(fixed.out)).toBe(
      "Next step: Apply the fix named on each failed check, then check again. Run `stack doctor`.",
    );
  });
});
