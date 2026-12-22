import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyConfig, writeConfig } from "../config.ts";
import {
  findProjectByName,
  findProjectsByName,
  listProjects,
  registerProject,
  registryPath,
  unregisterProject,
} from "../registry.ts";

describe("cross-project registry", () => {
  let previousDir: string | undefined;

  beforeEach(() => {
    previousDir = process.env.STACK_REGISTRY_DIR;
    process.env.STACK_REGISTRY_DIR = mkdtempSync(join(tmpdir(), "stack-registry-"));
  });

  afterEach(() => {
    if (previousDir === undefined) Reflect.deleteProperty(process.env, "STACK_REGISTRY_DIR");
    else process.env.STACK_REGISTRY_DIR = previousDir;
  });

  test("registryPath honors STACK_REGISTRY_DIR override", () => {
    expect(registryPath().startsWith(process.env.STACK_REGISTRY_DIR ?? "")).toBe(true);
  });

  test("writeConfig auto-registers the cwd", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "stack-auto-reg-"));
    await writeConfig(emptyConfig("auto"), cwd);
    const projects = await listProjects();
    expect(projects.length).toBe(1);
    expect(projects[0].path).toBe(cwd);
    expect(projects[0].template).toBe("auto");
  });

  // A hand-edited or older registry must not surface as "looks like a Stack
  // bug": anything unusable in this cache is dropped and rebuilt.
  test("a registry of the wrong shape reads as its usable entries", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "stack-shape-reg-"));
    await writeConfig(emptyConfig(), cwd);
    const good = (await listProjects())[0];
    for (const projects of [
      "x",
      { a: 1 },
      null,
      [5, null, "p", { name: "no-path" }, { path: cwd }],
    ]) {
      writeFileSync(registryPath(), JSON.stringify({ version: "1", projects }));
      expect(await listProjects()).toEqual([]);
      expect(await findProjectByName("no-path")).toBeUndefined();
      expect(await unregisterProject(cwd)).toBe(false);
    }
    writeFileSync(registryPath(), JSON.stringify({ projects: [7, good, { name: "x" }] }));
    expect(await listProjects()).toEqual([good]);
    writeFileSync(registryPath(), "[]");
    expect(await listProjects()).toEqual([]);
    writeFileSync(registryPath(), "null");
    expect(await listProjects()).toEqual([]);
    // Registering over a damaged file rewrites it whole.
    writeFileSync(registryPath(), JSON.stringify({ projects: "x" }));
    expect((await registerProject(cwd))?.path).toBe(cwd);
    expect((await listProjects()).map((p) => p.path)).toEqual([cwd]);
  });

  test("registerProject noops on directories without .stack.toml", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "stack-bare-"));
    const entry = await registerProject(cwd);
    expect(entry).toBeUndefined();
    const projects = await listProjects();
    expect(projects.length).toBe(0);
  });

  test("findProjectByName finds exact and case-insensitive matches", async () => {
    const cwd1 = mkdtempSync(join(tmpdir(), "stack-alpha-"));
    const cwd2 = mkdtempSync(join(tmpdir(), "stack-beta-"));
    await writeConfig(emptyConfig(), cwd1);
    await writeConfig(emptyConfig(), cwd2);
    const all = await listProjects();
    const firstName = all[0].name;
    const found = await findProjectByName(firstName);
    expect(found?.path).toBe(all[0].path);
    const foundCaseInsensitive = await findProjectByName(firstName.toUpperCase());
    expect(foundCaseInsensitive?.path).toBe(all[0].path);
  });

  test("findProjectsByName returns every project sharing a name", async () => {
    const parents = [
      mkdtempSync(join(tmpdir(), "stack-p1-")),
      mkdtempSync(join(tmpdir(), "stack-p2-")),
    ];
    for (const parent of parents) {
      const dir = join(parent, "app");
      mkdirSync(dir);
      await writeConfig(emptyConfig(), dir);
    }
    const found = await findProjectsByName("app");
    expect(found.map((p) => p.path).sort()).toEqual(parents.map((d) => join(d, "app")).sort());
    expect(await findProjectsByName("nothing-here")).toEqual([]);
  });

  test("unregisterProject removes without deleting files", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "stack-unreg-"));
    await writeConfig(emptyConfig(), cwd);
    expect((await listProjects()).length).toBe(1);
    await unregisterProject(cwd);
    expect((await listProjects()).length).toBe(0);
  });

  test("unregisterProject reports whether anything was removed", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "stack-unreg-bool-"));
    await writeConfig(emptyConfig(), cwd);
    expect(await unregisterProject(join(cwd, "not-registered"))).toBe(false);
    expect((await listProjects()).length).toBe(1);
    expect(await unregisterProject(cwd)).toBe(true);
    expect(await unregisterProject(cwd)).toBe(false);
  });

  test("listProjects prunes entries whose .stack.toml was deleted", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "stack-prune-"));
    await writeConfig(emptyConfig(), cwd);
    // Simulate the file vanishing out from under us.
    const { rmSync } = await import("node:fs");
    rmSync(join(cwd, ".stack.toml"));
    const projects = await listProjects();
    expect(projects.length).toBe(0);
  });
});
