import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Harness, setupFakePhantom } from "../../../core/src/__tests__/_harness.ts";
import { runCli, tmpDirs } from "./_cli.ts";

/**
 * What a person sees from `stack env`, `stack env show` and `stack env diff`:
 * per-service presence dots, the orphan list, the counts footer and the
 * remediation guidance — with secret names only, never a stored value. The
 * --json contracts are pinned in info-env-json.test.ts; the `export`
 * subcommand in env-export.test.ts.
 */

const STORED_VALUE = "sk-test-not-a-real-key";

const newTmp = tmpDirs();

let h: Harness;
let dir: string;

beforeEach(() => {
  h = setupFakePhantom(
    { OPENAI_API_KEY: STORED_VALUE, LEFTOVER_TOKEN: "x" },
    { initialized: true },
  );
  dir = newTmp("stack-env-human-");
  writeFileSync(
    join(dir, ".stack.toml"),
    `[stack]\nversion = "1"\n\n[services.openai]\nprovider = "openai"\nsecrets = ["OPENAI_API_KEY"]\n\n[services.resend]\nprovider = "resend"\nsecrets = ["RESEND_API_KEY"]\n`,
  );
  writeFileSync(join(dir, ".stack.local.toml"), `[stack]\nproject_id = "stk_envhuman1"\n`);
});

afterEach(() => {
  h.cleanup();
});

function stack(args: string[], cwd = dir) {
  return runCli(args, cwd, {
    HOME: cwd,
    STACK_REGISTRY_DIR: join(cwd, "registry"),
    STACK_NO_UPDATE_CHECK: "1",
  });
}

describe("stack env show", () => {
  it("marks each declared secret present or missing, lists vault orphans, and totals them", () => {
    const r = stack(["env", "show"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("stack env show");
    for (const name of ["openai", "resend"]) expect(r.stdout).toContain(name);
    // Present: green dot + the masked marker — never the value.
    expect(r.stdout).toContain(`● ${"OPENAI_API_KEY".padEnd(30)}`);
    expect(r.stdout).toContain("(phm_…)");
    expect(r.stdout).not.toContain(STORED_VALUE);
    // Missing: hollow dot + "missing".
    expect(r.stdout).toContain("○ RESEND_API_KEY");
    expect(r.stdout).toContain("missing");
    // Orphans: a vault key no service declares.
    expect(r.stdout).toContain("orphans in vault");
    expect(r.stdout).toContain("LEFTOVER_TOKEN");
    expect(r.stdout).toContain("2 declared · 2 in vault · 1 orphan(s)");
  });

  it("rejects an undeclared --env instead of printing a report for it", () => {
    const human = stack(["env", "show", "--env", "prdo"]);
    expect(human.code).toBe(1);
    const out = human.stdout + human.stderr;
    expect(out).toContain('Unknown environment "prdo". This project declares: dev.');
    expect(out).toContain('[[environments]] name = "prdo"');
    expect(out).not.toContain("orphans in vault");

    const json = stack(["env", "show", "--env", "prdo", "--json"]);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.stdout).error).toContain('Unknown environment "prdo"');

    expect(stack(["env", "show", "--env", "dev"]).code).toBe(0);
  });

  it("bare `stack env` is `stack env show`", () => {
    const bare = stack(["env"]);
    const shown = stack(["env", "show"]);
    expect(bare.code).toBe(0);
    expect(bare.stdout).toContain("stack env show");
    for (const needle of ["OPENAI_API_KEY", "RESEND_API_KEY", "LEFTOVER_TOKEN", "2 declared"]) {
      expect(bare.stdout).toContain(needle);
      expect(shown.stdout).toContain(needle);
    }
  });

  it("--env names the overlay being previewed without changing the checks", () => {
    const toml = join(dir, ".stack.toml");
    writeFileSync(toml, `${readFileSync(toml, "utf8")}\n[[environments]]\nname = "prod"\n`);
    const r = stack(["env", "show", "--env", "prod"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("stack env show (prod)");
    // `environments[].overrides` is stored data, not consumed: the preview
    // shows the same declared names and vault presence for every label.
    expect(r.stdout).toContain("OPENAI_API_KEY");
    expect(r.stdout).toContain("2 declared · 2 in vault · 1 orphan(s)");
  });

  it("exits non-zero outside a project, naming what it looked for", () => {
    const empty = newTmp("stack-env-noproj-");
    const r = stack(["env", "show"], empty);
    expect(r.code).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toContain(".stack.toml");
  });
});

describe("stack env diff", () => {
  it("names each missing secret, points at import/doctor, and exits 1", () => {
    const r = stack(["env", "diff"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("○ RESEND_API_KEY");
    expect(r.stdout).not.toContain("○ OPENAI_API_KEY");
    expect(r.stdout).not.toContain(STORED_VALUE);
    const out = `${r.stdout}${r.stderr}`;
    expect(out).toContain("1 declared secret(s) are not in the Phantom vault");
    expect(out).toContain("stack import");
    expect(out).toContain("stack doctor --fix");
  });

  it("reports ok and exits 0 when every declared secret is stored", () => {
    writeFileSync(
      join(dir, ".stack.toml"),
      `[stack]\nversion = "1"\n\n[services.openai]\nprovider = "openai"\nsecrets = ["OPENAI_API_KEY"]\n`,
    );
    const r = stack(["env", "diff"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("All declared secrets present.");
  });
});
