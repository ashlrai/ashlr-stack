/**
 * The JSON read tools (stack_providers / stack_templates_list /
 * stack_recommend without save / stack_list / stack_deps /
 * stack_projects_list / stack_scan) are served in-process instead of spawning
 * the CLI: they read only the embedded provider catalog, the project config,
 * the local registry and the project directory listing. A marker file written
 * by a fake STACK_BIN proves no dispatch happened. The human text of
 * stack_list, stack_status, stack_providers, stack_templates_list, stack_deps
 * and stack_projects_list is rendered in-process too and must equal what the
 * CLI prints; the other tools' non-JSON and stateful (`save`) forms still
 * reach the CLI.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { runCatalogTool } from "../src/local-tools.ts";

let root: string;
let marker: string;
let client: Client;
// The server's registry directory, for CLI runs that must read the same registry.
const REGISTRY_ENV = { get STACK_REGISTRY_DIR() { return join(root, ".stack"); } };

function text(res: { content: unknown }): string {
  return (res.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
}

// What the server's spawned CLI printed for the same call: no colors, on a pipe.
function cliText(args: string[], extraEnv: Record<string, string> = {}): string {
  const run = spawnSync(
    process.execPath,
    ["run", join(import.meta.dir, "../../cli/src/index.ts"), ...args],
    {
      cwd: root,
      env: {
        HOME: root,
        USERPROFILE: root,
        PATH: process.env.PATH ?? "",
        NO_COLOR: "1",
        CI: "1",
        ...extraEnv,
      },
      encoding: "utf-8",
    },
  );
  expect(run.status).toBe(0);
  return run.stdout;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "stack-catalog-local-"));
  marker = join(root, "cli-called");
  const fake = join(root, "stack.cjs");
  writeFileSync(
    fake,
    'const fs = require("node:fs");\nfs.writeFileSync(process.env.CLI_MARKER, "");\nprocess.stdout.write("contract fixture\\n");\n',
  );
  client = new Client({ name: "catalog-local-test", version: "0.0.1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["run", join(import.meta.dir, "../src/server.ts")],
      cwd: root,
      env: {
        HOME: root,
        // os.homedir() reads USERPROFILE on Windows, so pin the registry to the temp root too.
        USERPROFILE: root,
        STACK_REGISTRY_DIR: join(root, ".stack"),
        CLI_MARKER: marker,
        STACK_BIN: fake,
        PATH: process.env.PATH ?? "",
      },
    }),
  );
}, 15_000);

afterAll(async () => {
  try {
    await client?.close();
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe("catalog tools served in-process", () => {
  test("stack_providers json: true does not invoke the CLI", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_providers", arguments: { json: true } });
    expect(res.isError).toBe(false);
    const report = JSON.parse(text(res));
    expect(report.schema).toBe("ashlr.stack.providers/v1");
    expect(report.total).toBeGreaterThan(0);
    expect(existsSync(marker)).toBe(false);
  }, 15_000);

  test("stack_templates_list json: true does not invoke the CLI", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_templates_list", arguments: { json: true } });
    expect(res.isError).toBe(false);
    const report = JSON.parse(text(res));
    expect(report.schema).toBe("ashlr.stack.templates/v1");
    expect(existsSync(marker)).toBe(false);
  }, 15_000);

  test("stack_recommend without save does not invoke the CLI", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({
      name: "stack_recommend",
      arguments: { query: "postgres database" },
    });
    expect(res.isError).toBe(false);
    const report = JSON.parse(text(res));
    expect(Array.isArray(report.hits)).toBe(true);
    expect(report.hits.length).toBeGreaterThan(0);
    expect(existsSync(marker)).toBe(false);
  }, 15_000);

  test("stack_recommend with save: true still invokes the CLI", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({
      name: "stack_recommend",
      arguments: { query: "postgres database", save: true },
    });
    expect(res.isError).toBe(false);
    expect(text(res)).toBe("contract fixture");
    expect(existsSync(marker)).toBe(true);
  }, 15_000);

  test("stack_providers without json renders the CLI's text in-process", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_providers", arguments: {} });
    expect(res.isError).toBe(false);
    expect(text(res)).toBe(cliText(["providers"]).trim());
    expect(text(res)).toContain("providers total. Add one with: stack add <name>");
    expect(existsSync(marker)).toBe(false);
  }, 30_000);

  test("stack_providers with a category renders that category's text in-process", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_providers", arguments: { category: "AI" } });
    expect(res.isError).toBe(false);
    expect(text(res)).toBe(cliText(["providers", "--category", "AI"]).trim());
    expect(text(res)).toContain("providers in ai.");
    expect(existsSync(marker)).toBe(false);
  }, 30_000);

  test("stack_providers with an unknown category and no json still invokes the CLI", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_providers", arguments: { category: "nope" } });
    expect(text(res)).toBe("contract fixture");
    expect(existsSync(marker)).toBe(true);
  }, 15_000);

  test("stack_templates_list without json renders the CLI's text in-process", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_templates_list", arguments: {} });
    expect(res.isError).toBe(false);
    expect(text(res)).toBe(cliText(["templates", "list"]).trim());
    expect(text(res)).toContain("· nextjs-supabase-posthog");
    expect(existsSync(marker)).toBe(false);
  }, 30_000);

  test("stack_env_diff without json still invokes the CLI", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_env_diff", arguments: {} });
    expect(res.isError).toBe(false);
    expect(text(res)).toBe("contract fixture");
    expect(existsSync(marker)).toBe(true);
  }, 15_000);

  test("stack_projects_list without json renders the empty registry in-process", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_projects_list", arguments: {} });
    expect(res.isError).toBe(false);
    expect(text(res)).toBe(cliText(["projects", "list"], REGISTRY_ENV).trim());
    expect(text(res)).toContain("No projects registered yet.");
    expect(existsSync(marker)).toBe(false);
  }, 30_000);

  // The server cwd (`root`) becomes a registered project for these tests.
  function writeProjectConfig() {
    writeFileSync(
      join(root, ".stack.toml"),
      '[stack]\nversion = "1"\n\n[services.openai]\nprovider = "openai"\nsecrets = ["OPENAI_API_KEY"]\n',
    );
    writeFileSync(join(root, ".stack.local.toml"), '[stack]\nproject_id = "stk_local001"\n');
  }

  test("stack_list json: true reads the project config in-process", async () => {
    writeProjectConfig();
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_list", arguments: { json: true } });
    expect(res.isError).toBe(false);
    const report = JSON.parse(text(res));
    expect(report.schema).toBe("ashlr.stack.list/v1");
    expect(report.project_id).toBe("stk_local001");
    expect(report.services.map((s: { name: string }) => s.name)).toEqual(["openai"]);
    expect(existsSync(marker)).toBe(false);
  }, 15_000);

  test("stack_list json: true without a config returns the CLI's error payload", async () => {
    rmSync(join(root, ".stack.toml"), { force: true });
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_list", arguments: { json: true } });
    expect(res.isError).toBe(true);
    const report = JSON.parse(text(res));
    expect(report.schema).toBe("ashlr.stack.error/v1");
    expect(report.error).toContain(".stack.toml");
    expect(existsSync(marker)).toBe(false);
  }, 15_000);

  test("stack_deps json: true reads the project config in-process", async () => {
    writeProjectConfig();
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_deps", arguments: { json: true } });
    expect(res.isError).toBe(false);
    const report = JSON.parse(text(res));
    expect(report.schema).toBe("ashlr.stack.deps/v1");
    expect(report.categories[0].services[0].name).toBe("openai");
    expect(existsSync(marker)).toBe(false);
  }, 15_000);

  test("stack_projects_list json: true reads the local registry in-process", async () => {
    writeProjectConfig();
    mkdirSync(join(root, ".stack"), { recursive: true });
    writeFileSync(
      join(root, ".stack", "projects.json"),
      JSON.stringify({
        version: "1",
        projects: [
          {
            path: root,
            name: "proj",
            project_id: "stk_local001",
            template: null,
            services: ["openai"],
            last_seen: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
    );
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_projects_list", arguments: { json: true } });
    expect(res.isError).toBe(false);
    const report = JSON.parse(text(res));
    expect(report.schema).toBe("ashlr.stack.projects/v1");
    expect(report.total).toBe(1);
    expect(report.projects[0].name).toBe("proj");
    expect(existsSync(marker)).toBe(false);
  }, 15_000);

  test("stack_deps and stack_projects_list without json match the CLI's text, no spawn", async () => {
    // A known provider with an MCP tag, plus an unknown one the graph must name.
    writeFileSync(
      join(root, ".stack.toml"),
      '[stack]\nversion = "1"\ntemplate = "starter"\n\n[services.openai]\nprovider = "openai"\nsecrets = ["OPENAI_API_KEY"]\nmcp = "openai"\n\n[services.web]\nprovider = "vercel"\nsecrets = ["VERCEL_TOKEN"]\n\n[services.ghost]\nprovider = "not-a-provider"\nsecrets = []\n',
    );
    writeFileSync(join(root, ".stack.local.toml"), '[stack]\nproject_id = "stk_local001"\n');
    rmSync(marker, { force: true });

    const deps = await client.callTool({ name: "stack_deps", arguments: {} });
    expect(deps.isError).toBe(false);
    expect(text(deps)).toBe(cliText(["deps"]).trim());
    expect(text(deps)).toContain("OpenAI mcp:openai");
    expect(text(deps)).toContain('ghost: unknown provider "not-a-provider"');
    expect(text(deps)).toContain("3 services · 2 secrets · 1 MCP server(s)");

    // The registry written by the json test above: one project, with services.
    const projects = await client.callTool({ name: "stack_projects_list", arguments: {} });
    expect(projects.isError).toBe(false);
    expect(text(projects)).toBe(cliText(["projects", "list"], REGISTRY_ENV).trim());
    expect(text(projects)).toContain("● proj  stk_local001");
    expect(existsSync(marker)).toBe(false);
    writeProjectConfig();
  }, 30_000);

  test("stack_list without json renders the project's text in-process", async () => {
    writeProjectConfig();
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_list", arguments: {} });
    expect(res.isError).toBe(false);
    expect(text(res)).toContain("stk_local001  (1 services)");
    expect(text(res)).toContain("● openai");
    expect(text(res)).toContain("secrets: OPENAI_API_KEY");
    expect(existsSync(marker)).toBe(false);
  }, 15_000);

  test("stack_status without json renders the project's text in-process", async () => {
    writeProjectConfig();
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_status", arguments: {} });
    expect(res.isError).toBe(false);
    expect(text(res)).toContain("Ashlr Stack");
    expect(text(res)).toContain("stk_local001");
    expect(text(res)).toContain("1 configured");
    expect(text(res)).toContain("Next step:");
    // Piped text carries no ANSI colour codes.
    expect(text(res)).not.toContain("\u001b[");
    expect(existsSync(marker)).toBe(false);
  }, 15_000);

  test("stack_list without json and without a config still invokes the CLI", async () => {
    rmSync(join(root, ".stack.toml"), { force: true });
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_list", arguments: {} });
    expect(res.isError).toBe(false);
    expect(text(res)).toBe("contract fixture");
    expect(existsSync(marker)).toBe(true);
  }, 15_000);

  test("stack_scan reads the project directory in-process", async () => {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ dependencies: { "@supabase/supabase-js": "^2.45.0" } }),
    );
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_scan", arguments: {} });
    expect(res.isError).toBe(false);
    const report = JSON.parse(text(res));
    expect(report.hits.map((h: { provider: string }) => h.provider)).toEqual(["supabase"]);
    expect(existsSync(marker)).toBe(false);
    rmSync(join(root, "package.json"), { force: true });
  }, 15_000);

  test("stack_scan on a bad confidence answers like the CLI without spawning", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({
      name: "stack_scan",
      arguments: { confidence: "nope" },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain('Unknown confidence "nope"');
    expect(existsSync(marker)).toBe(false);
  }, 15_000);
});

describe("runCatalogTool", () => {
  test("human providers and templates text is byte-identical to the CLI's stdout", async () => {
    for (const json of [undefined, false]) {
      expect(await runCatalogTool("stack_providers", { json })).toEqual({
        stdout: cliText(["providers"]),
        stderr: "",
        code: 0,
      });
    }
    expect(await runCatalogTool("stack_providers", { category: " Database " })).toEqual({
      stdout: cliText(["providers", "--category", " Database "]),
      stderr: "",
      code: 0,
    });
    expect(await runCatalogTool("stack_templates_list", {})).toEqual({
      stdout: cliText(["templates", "list"]),
      stderr: "",
      code: 0,
    });
  }, 30_000);

  test("returns undefined for non-catalog tools and non-JSON catalog calls", async () => {
    await expect(runCatalogTool("stack_providers", { category: "nope" })).resolves.toBeUndefined();
    await expect(runCatalogTool("stack_list", {}, "/nonexistent-stack-dir")).resolves.toBeUndefined();
    await expect(runCatalogTool("stack_deps", {}, "/nonexistent-stack-dir")).resolves.toBeUndefined();
    await expect(runCatalogTool("stack_env_diff", {})).resolves.toBeUndefined();
    await expect(
      runCatalogTool("stack_recommend", { query: "x", save: true }),
    ).resolves.toBeUndefined();
  });

  test("stack_deps json without a project fails with the CLI's error schema", async () => {
    const res = await runCatalogTool("stack_deps", { json: true }, "/nonexistent-stack-dir");
    expect(res?.code).toBe(1);
    const body = JSON.parse(res?.stdout ?? "");
    expect(body.schema).toBe("ashlr.stack.error/v1");
    expect(body.error).toContain("stack init");
  });

  test("stack_providers rejects an unknown category like the CLI does", async () => {
    const res = await runCatalogTool("stack_providers", { json: true, category: "nope" });
    expect(res?.code).toBe(1);
    const body = JSON.parse(res?.stdout ?? "");
    expect(body.error).toContain('Unknown category "nope"');
    expect(body.error).toContain("database");
  });

  test("stack_providers filters to a known category", async () => {
    const res = await runCatalogTool("stack_providers", { json: true, category: "AI" });
    expect(res?.code).toBe(0);
    const body = JSON.parse(res?.stdout ?? "");
    expect(body.category).toBe("ai");
    expect(body.providers.length).toBeGreaterThan(0);
    expect(body.providers.every((p: { category: string }) => p.category === "ai")).toBe(true);
  });

  test("stack_recommend reports invalid --k like the CLI does", async () => {
    const res = await runCatalogTool("stack_recommend", { query: "db", k: 0 });
    expect(res?.code).toBe(1);
    expect(res?.stderr).toContain('Invalid --k "0"');
    expect(res?.stdout).toBe("");
  });
});
