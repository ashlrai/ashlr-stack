import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCli, tmpDirs } from "./_cli.ts";

/**
 * Registry names are directory basenames, so two checkouts (or git worktrees)
 * of one repo register under the same name. `projects where` and
 * `projects remove` must not silently act on whichever came first.
 */

const newTmp = tmpDirs();

function setup() {
  const root = realpathSync(newTmp("stack-same-name-"));
  const registry = join(root, "reg");
  const run = (args: string[], cwd: string) =>
    runCli(args, cwd, { HOME: root, STACK_REGISTRY_DIR: registry, STACK_TELEMETRY: "0" });
  const project = (parent: string, name: string) => {
    const dir = join(root, parent, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".stack.toml"), '[stack]\nversion = "1"\n');
    writeFileSync(join(dir, ".stack.local.toml"), `[stack]\nproject_id = "stk_${parent}0001"\n`);
    expect(run(["projects", "register"], dir).code).toBe(0);
    return dir;
  };
  const names = () =>
    (JSON.parse(run(["projects", "list", "--json"], root).stdout).projects as { path: string }[])
      .map((p) => p.path)
      .sort();
  return { root, run, project, names };
}

describe("two registered projects with one name", () => {
  test("`where` refuses to guess and lists both paths", () => {
    const { root, run, project } = setup();
    const a = project("one", "app");
    const b = project("two", "app");
    const r = run(["projects", "where", "app"], root);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain('More than one registered project is named "app"');
    expect(r.stderr).toContain(a);
    expect(r.stderr).toContain(b);
  });

  test("`remove <name>` changes nothing; `remove <path>` drops exactly that one", () => {
    const { root, run, project, names } = setup();
    const a = project("one", "app");
    const b = project("two", "app");
    const refused = run(["projects", "remove", "app"], root);
    expect(refused.code).toBe(1);
    expect(`${refused.stdout}${refused.stderr}`).toContain("Nothing changed");
    expect(names()).toEqual([a, b].sort());

    expect(run(["projects", "remove", a], root).code).toBe(0);
    expect(names()).toEqual([b]);
    // The name is unambiguous again.
    expect(run(["projects", "where", "app"], root).stdout.trim()).toBe(b);
  });

  test("a unique name still resolves, and exact beats case-insensitive", () => {
    const { root, run, project } = setup();
    const lower = project("one", "app");
    project("two", "App");
    expect(run(["projects", "where", "app"], root).stdout.trim()).toBe(lower);
  });
});
