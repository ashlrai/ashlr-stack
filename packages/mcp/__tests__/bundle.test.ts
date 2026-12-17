/**
 * The Node bundle (dist/server.js) is built by src/build.ts, which swaps the
 * MCP SDK's Ajv provider for NoJsonSchemaValidator. Ajv was about a third of
 * the bundle and was constructed on every server start for a feature
 * (form elicitation) this server never uses.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { AjvJsonSchemaValidator, NoJsonSchemaValidator } from "../src/no-schema-validator.ts";

const packageDir = join(import.meta.dir, "..");
const bundlePath = join(packageDir, "dist", "server.js");

beforeAll(() => {
  // Always rebuild so the assertions see the current source and build script.
  const build = spawnSync(process.execPath, ["run", "build"], { cwd: packageDir, stdio: "pipe" });
  if (build.status !== 0) throw new Error(`mcp build failed:\n${build.stdout}${build.stderr}`);
}, 30_000);

describe("dist/server.js", () => {
  test("is a node bundle that ships no Ajv", () => {
    const bundle = readFileSync(bundlePath, "utf8");
    expect(bundle.split("\n", 1)[0]).toBe("#!/usr/bin/env node");
    // Windows has no POSIX execute bits, so stat reports none there.
    if (process.platform !== "win32") expect(statSync(bundlePath).mode & 0o111).not.toBe(0);
    expect(bundle).not.toMatch(/\bajv\b/i);
    expect(bundle).not.toContain("fast-uri");
    expect(bundle).toContain("class NoJsonSchemaValidator");
  });

  test("bundles the SDK protocol schemas once", () => {
    // With a `#!` line on src/server.ts, Bun 1.3 emitted the SDK's types.js
    // twice (a second set of zod schemas built on every start, named
    // `JSONRPC_VERSION2` and so on) plus a second core/phantom-process.ts.
    const bundle = readFileSync(bundlePath, "utf8");
    expect(bundle.match(/^var JSONRPC_VERSION\d* =/gm)?.length).toBe(1);
    expect(bundle.match(/^function windowsGitBash\d*\(/gm)?.length).toBe(1);
    const source = readFileSync(join(packageDir, "src", "server.ts"), "utf8");
    expect(source.startsWith("#!")).toBe(false);
  });

  test("answers initialize and tools/list under node", async () => {
    const child = spawn("node", [bundlePath], { stdio: ["pipe", "pipe", "pipe"] });
    const replies: Array<{ id?: number; result?: Record<string, unknown> }> = [];
    let buffered = "";
    const gotBoth = new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffered += chunk;
        let newline = buffered.indexOf("\n");
        while (newline !== -1) {
          replies.push(JSON.parse(buffered.slice(0, newline)));
          buffered = buffered.slice(newline + 1);
          newline = buffered.indexOf("\n");
        }
        if (replies.some((r) => r.id === 2)) resolve();
      });
    });
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "bundle-test", version: "0" },
      },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    try {
      await gotBoth;
    } finally {
      child.stdin.end();
      child.kill();
    }
    const init = replies.find((r) => r.id === 1)?.result as { serverInfo?: { name?: string } };
    expect(init?.serverInfo?.name).toBe("ashlr-stack");
    const list = replies.find((r) => r.id === 2)?.result as { tools?: unknown[] };
    expect(list?.tools?.length).toBeGreaterThan(0);
  }, 15_000);
});

describe("NoJsonSchemaValidator", () => {
  test("fails closed instead of accepting unvalidated input", () => {
    expect(() => new NoJsonSchemaValidator().getValidator({ type: "object" })).toThrow(
      /does not bundle a JSON Schema validator/,
    );
  });

  test("exports the name the SDK imports from its Ajv provider", () => {
    expect(AjvJsonSchemaValidator).toBe(NoJsonSchemaValidator);
  });
});
