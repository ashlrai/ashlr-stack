import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli, tmpDirs } from "./_cli.ts";

/**
 * Run from a subdirectory of a project (the usual place for a terminal), the
 * commands that read `.stack.toml` from the current directory only must point
 * at the project root. `stack init` there would start a second project inside
 * the real one, so it is never the suggested step.
 */

const newTmp = tmpDirs();

function layout() {
  const root = realpathSync(newTmp("stack-subdir-"));
  const project = join(root, "my app");
  const sub = join(project, "src", "deep");
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(project, ".stack.toml"), '[stack]\nversion = "1"\n');
  writeFileSync(join(project, ".stack.local.toml"), '[stack]\nproject_id = "stk_subdir001"\n');
  const stack = (args: string[], cwd: string) =>
    runCli(args, cwd, {
      HOME: root,
      PATH: "/usr/bin:/bin", // no phantom: nothing in these checks needs it
      STACK_REGISTRY_DIR: join(root, "reg"),
      STACK_TELEMETRY: "0",
    });
  return { root, project, sub, stack };
}

describe("a subdirectory of a project", () => {
  test("status --json says to go to the root, not to run init", () => {
    const { project, sub, stack } = layout();
    const r = stack(["status", "--json"], sub);
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report.config.present).toBe(false);
    expect(report.next_step.command).toBe(`cd ${JSON.stringify(project)}`);
  });

  test("status prints the project root instead of `run stack init`", () => {
    const { project, sub, stack } = layout();
    const r = stack(["status"], sub);
    expect(r.stdout).toContain(`missing here — project root is ${project}`);
    expect(r.stdout).not.toContain("stack init");
  });

  test("doctor --json and doctor agree with the error text", () => {
    const { project, sub, stack } = layout();
    const json = stack(["doctor", "--json"], sub);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.stdout).next_step.command).toBe(`cd ${JSON.stringify(project)}`);
    const human = stack(["doctor"], sub);
    expect(human.code).toBe(1);
    expect(human.stdout).toContain(`Run \`cd ${JSON.stringify(project)}\``);
  });

  test("outside any project the next step is still stack init", () => {
    const { root, stack } = layout();
    const empty = join(root, "elsewhere");
    mkdirSync(empty);
    expect(JSON.parse(stack(["status", "--json"], empty).stdout).next_step.command).toBe(
      "stack init",
    );
    expect(JSON.parse(stack(["doctor", "--json"], empty).stdout).next_step.command).toBe(
      "stack init",
    );
  });

  test("at the project root the report is unchanged", () => {
    const { project, stack } = layout();
    const report = JSON.parse(stack(["status", "--json"], project).stdout);
    expect(report.config).toEqual({ present: true, project_id: "stk_subdir001", template: null });
    expect(report.next_step.command).not.toStartWith("cd ");
  });
});
