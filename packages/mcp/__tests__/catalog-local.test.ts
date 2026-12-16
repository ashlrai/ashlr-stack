/**
 * The JSON catalog tools (stack_providers / stack_templates_list /
 * stack_recommend without save) are served in-process instead of spawning the
 * CLI: they read only the embedded provider catalog. A marker file written by
 * a fake STACK_BIN proves no dispatch happened; the same tools' non-JSON and
 * stateful (`save`) forms still reach the CLI.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { runCatalogTool } from "../src/local-tools.ts";

let root: string;
let marker: string;
let client: Client;

function text(res: { content: unknown }): string {
  return (res.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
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

  test("stack_providers without json still invokes the CLI", async () => {
    rmSync(marker, { force: true });
    const res = await client.callTool({ name: "stack_providers", arguments: {} });
    expect(res.isError).toBe(false);
    expect(text(res)).toBe("contract fixture");
    expect(existsSync(marker)).toBe(true);
  }, 15_000);
});

describe("runCatalogTool", () => {
  test("returns undefined for non-catalog tools and non-JSON catalog calls", async () => {
    await expect(runCatalogTool("stack_list", { json: true })).resolves.toBeUndefined();
    await expect(runCatalogTool("stack_providers", {})).resolves.toBeUndefined();
    await expect(runCatalogTool("stack_providers", { json: false })).resolves.toBeUndefined();
    await expect(runCatalogTool("stack_templates_list", {})).resolves.toBeUndefined();
    await expect(
      runCatalogTool("stack_recommend", { query: "x", save: true }),
    ).resolves.toBeUndefined();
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
