/**
 * A teammate's fresh clone: the committed `.stack.toml` names the services,
 * and there is no `.stack.local.toml` yet, so no service has a resource id
 * or a creation date. `stack clone` sends that person to `stack doctor --fix`.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prependPath, writeShimmedExecutable } from "../../../core/src/__tests__/_harness.ts";
import { runCli, tmpDirs } from "./_cli.ts";

const tmp = tmpDirs();

const SHAPE = `[stack]
version = "1"

[services.openai]
provider = "openai"
secrets = ["OPENAI_API_KEY"]

[services.llm]
provider = "anthropic"
secrets = ["ANTHROPIC_API_KEY"]
`;

/** A cloned project plus a Phantom whose vault is empty and readable. */
function clone() {
  const root = tmp("stack-fresh-clone-");
  const project = join(root, "project");
  const bin = join(root, "bin");
  const calls = join(root, "calls");
  for (const dir of [project, bin, join(root, "home")]) mkdirSync(dir);
  writeFileSync(join(project, ".stack.toml"), SHAPE);
  writeFileSync(calls, "");
  writeShimmedExecutable(
    bin,
    "phantom",
    `#!/bin/sh
printf '%s\\n' "$1" >> '${calls.replace(/\\/g, "/")}'
case "$1" in
 --version) echo fixture;;
 status) echo '{"schema_version":1,"inspection":"metadata-only","initialized":true}';;
 list) echo '[]';;
 *) exit 88;;
esac
`,
  );
  const stack = (...args: string[]) => {
    const r = runCli(
      args,
      project,
      {
        HOME: join(root, "home"),
        PATH: prependPath(bin),
        STACK_REGISTRY_DIR: join(root, "registry"),
        STACK_TELEMETRY: "0",
        STACK_NO_UPDATE_CHECK: "1",
      },
      { timeout: 30_000, fallbackCode: -1 },
    );
    const out = `${r.stdout}${r.stderr}`;
    expect(out).not.toMatch(/\n\s+at /);
    return { code: r.code, stdout: r.stdout, out };
  };
  return {
    project,
    stack,
    phantomCalls: () => readFileSync(calls, "utf8").split("\n").filter(Boolean),
  };
}

describe("stack doctor --fix in a fresh clone", () => {
  test("re-runs setup for each service instead of refusing it as already added", () => {
    const c = clone();
    const r = c.stack("doctor", "--fix");

    expect(r.code).toBe(1);
    expect(r.out).toContain("openai: OPENAI_API_KEY missing from vault");
    expect(r.out).toContain("Attempting remediation");
    expect(r.out).not.toContain("already in this stack");
    // No terminal here, so a key cannot be typed: say who can finish the job
    // and with which command. `stack add` would refuse a service that exists.
    expect(r.out).toContain("can only be entered in an interactive terminal");
    expect(r.out).toContain("run `stack doctor --fix` in their own terminal");
    expect(r.out).not.toContain("`stack add openai`");
    expect(r.out).not.toContain("re-wired");
  });

  test("a service named differently from its provider is repaired as that provider", () => {
    const c = clone();
    const r = c.stack("doctor", "--fix");

    expect(r.out).toContain("llm: ANTHROPIC_API_KEY missing from vault");
    expect(r.out).toContain("llm: Anthropic has no usable credential");
    expect(r.out).not.toContain("No provider registered");
  });

  test("a repair that cannot finish writes nothing", () => {
    const c = clone();
    c.stack("doctor", "--fix");

    expect(readFileSync(join(c.project, ".stack.toml"), "utf8")).toBe(SHAPE);
    expect(existsSync(join(c.project, ".stack.local.toml"))).toBe(false);
    expect(existsSync(join(c.project, ".mcp.json"))).toBe(false);
    expect(c.phantomCalls()).not.toContain("add");
    expect(c.phantomCalls()).not.toContain("remove");
  });

  test("without --fix nothing is re-run", () => {
    const c = clone();
    const r = c.stack("doctor");

    expect(r.code).toBe(1);
    expect(r.out).toContain("openai: OPENAI_API_KEY missing from vault");
    expect(r.out).not.toContain("Attempting remediation");
  });
});

describe("stack info in a fresh clone", () => {
  test("does not invent a creation date for a service never set up here", () => {
    const c = clone();
    const r = c.stack("info", "openai");

    expect(r.code).toBe(0);
    expect(r.out).toContain("resource: (not provisioned)");
    expect(r.out).toContain("created:  (not recorded in this checkout)");
    expect(r.out).not.toContain("1970");
    expect(r.out).toContain("OPENAI_API_KEY");
  });

  test("--json reports the unknown date and resource as null", () => {
    const c = clone();
    const r = c.stack("info", "llm", "--json");

    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report).toMatchObject({
      schema: "ashlr.stack.info/v1",
      service: "llm",
      provider: "anthropic",
      resource_id: null,
      created_at: null,
      created_by: null,
      secrets: [{ name: "ANTHROPIC_API_KEY", in_vault: false }],
    });
  });

  test("reading never creates the local file", () => {
    const c = clone();
    c.stack("info", "openai");
    c.stack("info", "openai", "--json");

    expect(existsSync(join(c.project, ".stack.local.toml"))).toBe(false);
  });
});
