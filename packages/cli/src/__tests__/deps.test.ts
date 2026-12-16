import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `stack deps` without --json is the graph a person reads. It has to agree
 * with `stack deps --json` (pinned in list-json.test.ts): the same services,
 * the same totals, and nothing counted that is not shown or explained.
 */

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "index.ts");

const created: string[] = [];
afterEach(() => {
  while (created.length > 0) rmSync(created.pop() as string, { recursive: true, force: true });
});

function project(services: string, stack = ""): string {
  const dir = mkdtempSync(join(tmpdir(), "stack-deps-"));
  created.push(dir);
  writeFileSync(join(dir, ".stack.toml"), `[stack]\nversion = "1"\n${stack}\n${services}`);
  writeFileSync(join(dir, ".stack.local.toml"), '[stack]\nproject_id = "stk_deps00001"\n');
  return dir;
}

function deps(cwd: string, args: string[] = []) {
  const r = spawnSync(process.execPath, [CLI_ENTRY, "deps", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      NO_COLOR: "1",
      CI: "1",
      STACK_NO_UPDATE_CHECK: "1",
      STACK_TELEMETRY: "0",
    },
    timeout: 20_000,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  return { code: r.status, out, lines: out.split("\n") };
}

/** Index of the first line containing `needle`, failing the test when absent. */
function lineOf(lines: string[], needle: string): number {
  const i = lines.findIndex((l) => l.includes(needle));
  expect(`${needle}: line ${i}`).not.toBe(`${needle}: line -1`);
  return i;
}

const SERVICES = [
  "[services.web]",
  'provider = "vercel"',
  'secrets = ["VERCEL_TOKEN"]',
  "",
  "[services.openai]",
  'provider = "openai"',
  'secrets = ["OPENAI_API_KEY", "OPENAI_ORG_ID"]',
  'mcp = "openai"',
  "",
].join("\n");

describe("stack deps (human graph)", () => {
  test("groups services by category, A to Z, with secret names and MCP tags", () => {
    const r = deps(project(SERVICES, 'template = "starter"'));
    expect(r.code).toBe(0);
    expect(r.out).toContain("stk_deps00001");
    expect(r.out).toContain("template: starter");

    const ai = lineOf(r.lines, "ai");
    const openai = lineOf(r.lines, "OpenAI mcp:openai");
    const deploy = lineOf(r.lines, "deploy");
    const vercel = lineOf(r.lines, "Vercel");
    expect(ai).toBeLessThan(openai);
    expect(openai).toBeLessThan(lineOf(r.lines, "OPENAI_API_KEY"));
    expect(lineOf(r.lines, "OPENAI_ORG_ID")).toBeLessThan(deploy);
    expect(deploy).toBeLessThan(vercel);
    expect(vercel).toBeLessThan(lineOf(r.lines, "VERCEL_TOKEN"));
    // A service with no MCP server carries no tag.
    expect(r.lines[vercel]).not.toContain("mcp:");

    expect(r.out).toContain("2 services · 3 secrets · 1 MCP server(s)");
  });

  test("shows a service by its provider even when it is named differently", () => {
    const r = deps(project(SERVICES));
    // `[services.web]` is Vercel: the entry's `provider` decides, not its key.
    expect(r.out).toContain("Vercel");
    expect(r.out).not.toContain("unknown provider");
  });

  test("a service with an unknown provider is named, not silently dropped", () => {
    const r = deps(
      project(
        `${SERVICES}\n[services.ghost]\nprovider = "not-a-provider"\nsecrets = ["GHOST_TOKEN"]\n`,
      ),
    );
    expect(r.code).toBe(0);
    // The footer counts it, so the graph has to account for it.
    expect(r.out).toContain("3 services · 4 secrets · 1 MCP server(s)");
    const ghost = r.lines[lineOf(r.lines, "ghost")];
    expect(ghost).toContain('unknown provider "not-a-provider"');
    expect(ghost).toContain("`stack providers`");
    expect(r.out).toContain("OpenAI");
  });

  test("agrees with --json on what is in the stack", () => {
    const cwd = project(
      `${SERVICES}\n[services.ghost]\nprovider = "not-a-provider"\nsecrets = ["GHOST_TOKEN"]\n`,
    );
    const human = deps(cwd);
    const report = JSON.parse(deps(cwd, ["--json"]).out);
    const { services, secrets, mcp } = report.totals;
    expect(human.out).toContain(`${services} services · ${secrets} secrets · ${mcp} MCP server(s)`);
    for (const { category, services: items } of report.categories) {
      expect(human.out).toContain(category);
      for (const item of items) {
        expect(human.out).toContain(item.displayName);
        for (const secret of item.secrets) expect(human.out).toContain(secret);
      }
    }
    for (const name of report.unresolved) expect(human.out).toContain(name);
  });

  test("a service declared without secrets still renders", () => {
    const r = deps(project('[services.openai]\nprovider = "openai"\n'));
    expect(r.code).toBe(0);
    expect(r.out).toContain("OpenAI");
    expect(r.out).toContain("1 services · 0 secrets · 0 MCP server(s)");
  });

  test("an empty stack says so and exits 0", () => {
    const r = deps(project(""));
    expect(r.code).toBe(0);
    expect(r.out).toContain("No services yet.");
  });

  test("outside a project: exit 1 and the command that fixes it", () => {
    const dir = mkdtempSync(join(tmpdir(), "stack-deps-"));
    created.push(dir);
    const r = deps(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Run `stack init` first.");
    expect(r.out).not.toMatch(/^\s+at .+:\d+:\d+\)?$/m);
  });
});
