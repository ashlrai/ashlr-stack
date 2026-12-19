/**
 * The Node bundle (dist/server.js) is built by src/build.ts, which swaps the
 * MCP SDK's Ajv provider for NoJsonSchemaValidator. Ajv was about a third of
 * the bundle and was constructed on every server start for a feature
 * (form elicitation) this server never uses.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AjvJsonSchemaValidator, NoJsonSchemaValidator } from "../src/no-schema-validator.ts";
// The release scripts' shared stdio JSON-RPC client (untyped .mjs — annotate below).
import { mcpJsonRpc } from "../../../scripts/mcp-jsonrpc.mjs";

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
    // The build splits, so count across the entry and every chunk.
    const dist = join(packageDir, "dist");
    const bundle = readdirSync(dist)
      .filter((f) => f.endsWith(".js"))
      .map((f) => readFileSync(join(dist, f), "utf8"))
      .join("\n");
    expect(bundle.match(/^var JSONRPC_VERSION\d* =/gm)?.length).toBe(1);
    expect(bundle.match(/^function windowsGitBash\d*\(/gm)?.length).toBe(1);
    const source = readFileSync(join(packageDir, "src", "server.ts"), "utf8");
    expect(source.startsWith("#!")).toBe(false);
  });

  test("leaves the in-process catalog tools' core modules out of the entry", () => {
    // build.ts splits, so local-tools.ts's `await import()`s of
    // @ashlr/stack-core (reports, scan, config and every provider adapter)
    // become chunks loaded on the first catalog call. Unsplit, server.js
    // inlined 64 core modules (549 KB) and every start parsed them.
    const bundle = readFileSync(bundlePath, "utf8");
    const coreModules = bundle.match(/^\/\/ \.\.\/core\/src\/\S+/gm) ?? [];
    expect(coreModules.filter((m) => /providers\/|reports|detect-source|config/.test(m))).toEqual(
      [],
    );
    // Every chunk the entry links at startup ships next to it in dist/.
    for (const [, chunk] of bundle.matchAll(/^} from "\.\/(chunk-[\w-]+\.js)";$/gm)) {
      expect(statSync(join(packageDir, "dist", chunk!)).isFile()).toBe(true);
    }
  });

  test("answers initialize and tools/list under node", async () => {
    const child = spawn("node", [bundlePath], { stdio: ["pipe", "pipe", "pipe"] });
    const spawnFailed = new Promise<never>((_, reject) => child.once("error", reject));
    const rpc: {
      request(method: string, params?: object): Promise<{ result?: Record<string, unknown> }>;
      notify(method: string): void;
    } = mcpJsonRpc(child);
    const init = rpc.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "bundle-test", version: "0" },
    });
    rpc.notify("notifications/initialized");
    const list = rpc.request("tools/list");
    let initRes: { result?: Record<string, unknown> };
    let listRes: { result?: Record<string, unknown> };
    try {
      [initRes, listRes] = await Promise.race([Promise.all([init, list]), spawnFailed]);
    } finally {
      child.stdin.end();
      child.kill();
    }
    const initResult = initRes!.result as { serverInfo?: { name?: string } } | undefined;
    expect(initResult?.serverInfo?.name).toBe("ashlr-stack");
    const listResult = listRes!.result as { tools?: unknown[] } | undefined;
    expect(listResult?.tools?.length).toBeGreaterThan(0);
  }, 15_000);

  test("starts without child_process, fs.promises or readline", async () => {
    // Node's ESM loader reads every export of an imported builtin, so a static
    // `node:fs` import also loads fs.promises, readline and the REPL history
    // module. build.ts routes node:fs/process/util through require()
    // (scripts/lazy-node-builtins.ts); server.ts imports child_process on the
    // first CLI fallback and local-tools.ts imports json-file (fs/promises) on
    // the first catalog call.
    const dir = mkdtempSync(join(tmpdir(), "mcp-builtins-"));
    // CommonJS on purpose: require() reads no lazy getters, so the probe
    // itself loads nothing it then reports.
    const probe = join(dir, "probe.cjs");
    writeFileSync(
      probe,
      "process.on('exit', () => require('fs').writeSync(2, '\\n@@' + JSON.stringify(process.moduleLoadList) + '\\n'));\n",
    );
    const child = spawn("node", ["--require", probe, bundlePath], { stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const exited = new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => resolve());
    });
    try {
      const rpc: {
        request(method: string, params?: object): Promise<unknown>;
        notify(method: string): void;
      } = mcpJsonRpc(child);
      await rpc.request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "bundle-test", version: "0" },
      });
      rpc.notify("notifications/initialized");
      await rpc.request("tools/list");
      // Closing stdin ends the stdio transport; the server exits on its own.
      child.stdin.end();
      await exited;
    } finally {
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    }
    const line = stderr.split("\n").find((l) => l.startsWith("@@")) ?? "@@[]";
    const loaded = new Set(JSON.parse(line.slice(2)) as string[]);
    expect(loaded.size).toBeGreaterThan(0);
    for (const name of [
      "child_process",
      "internal/fs/promises",
      "internal/repl/history",
      "internal/readline/interface",
    ]) {
      expect(loaded.has(`NativeModule ${name}`)).toBe(false);
    }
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
