/**
 * Smoke tests for the compiled MCP server (dist/server.js).
 *
 * Spawns the server once via the MCP SDK StdioClientTransport, sends
 * tools/list, and validates the response shape. No real network or Phantom
 * calls are made — tools/list is fully self-contained inside the server.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import packageManifest from "../package.json";

const MCP_DIR = join(import.meta.dir, "..");
const SERVER_PATH = join(MCP_DIR, "dist", "server.js");
const SERVER_SRC = join(MCP_DIR, "src", "server.ts");
// The server spawns the `stack` bin of its @ashlr/stack dependency (the
// workspace's packages/cli), so tool calls need that dist built too.
const CLI_DIR = join(import.meta.dir, "..", "..", "cli");

// Expected tool names as defined in src/tools.ts TOOLS array (19 tools).
const EXPECTED_TOOL_NAMES = [
  "stack_init",
  "stack_import",
  "stack_scan",
  "stack_add",
  "stack_remove",
  "stack_list",
  "stack_info",
  "stack_status",
  "stack_env_show",
  "stack_env_diff",
  "stack_doctor",
  "stack_sync",
  "stack_providers",
  "stack_projects_list",
  "stack_deps",
  "stack_templates_list",
  "stack_upgrade",
  "stack_recommend",
  "stack_apply",
];

let client: Client;
let transport: StdioClientTransport;
let serverProcess: ChildProcess | undefined;

beforeAll(async () => {
  // A bundle left by another test or an earlier checkout can exist but be stale.
  for (const pkgDir of [CLI_DIR, MCP_DIR]) {
    const build = spawnSync(process.execPath, ["run", "build"], { cwd: pkgDir, stdio: "inherit" });
    if (build.status !== 0) {
      throw new Error(`Build of ${pkgDir} failed (exit ${build.status}) — cannot run tests.`);
    }
  }

  transport = new StdioClientTransport({
    command: "node",
    args: [SERVER_PATH],
  });

  // Capture the underlying process so we can SIGKILL on teardown failure.
  // StdioClientTransport exposes the process on ._process after start.
  client = new Client({ name: "test-client", version: "0.0.1" });
  await client.connect(transport);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  serverProcess = (transport as unknown as { _process?: ChildProcess })._process;
}, 10_000);

afterAll(async () => {
  try {
    await client.close();
  } catch {
    // best-effort — fall through to SIGKILL
  }
  if (serverProcess && !serverProcess.killed) {
    serverProcess.kill("SIGKILL");
  }
});

describe("MCP server smoke tests", () => {
  test("unknown protocol methods return an error with the request ID", async () => {
    const server = spawn("node", [SERVER_PATH], { stdio: ["pipe", "pipe", "pipe"] });
    const lines = createInterface({ input: server.stdout });
    try {
      const response = new Promise<string>((resolve, reject) => {
        lines.once("line", resolve);
        server.once("error", reject);
        server.once("exit", (code) => reject(new Error(`Server exited before responding: ${code}`)));
      });
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: "unknown-method-1", method: "unknown/method" })}\n`);
      const message = JSON.parse(await response);
      expect(message.jsonrpc).toBe("2.0");
      expect(message.id).toBe("unknown-method-1");
      expect(message.error?.code).toBe(-32601);
      expect(typeof message.error?.message).toBe("string");
    } finally {
      lines.close();
      server.kill();
    }
  });

  test("initialize reports the source package version", () => {
    expect(client.getServerVersion()?.version).toBe(packageManifest.version);
  });

  test("tools/list returns a non-empty tools array", async () => {
    const response = await client.listTools();
    expect(Array.isArray(response.tools)).toBe(true);
    expect(response.tools.length).toBeGreaterThan(0);
  });

  test("tools/list returns the expected tool count", async () => {
    const response = await client.listTools();
    // Report actual count — plan says 20, description says 19.
    expect(response.tools.length).toBe(EXPECTED_TOOL_NAMES.length);
  });

  test("each expected tool name is present in tools/list", async () => {
    const response = await client.listTools();
    const names = response.tools.map((t) => t.name);
    for (const expected of EXPECTED_TOOL_NAMES) {
      expect(names).toContain(expected);
    }
  });

  test("every tool has name, description, and inputSchema", async () => {
    const response = await client.listTools();
    for (const tool of response.tools) {
      expect(typeof tool.name).toBe("string");
      expect(tool.name.length).toBeGreaterThan(0);
      expect(typeof tool.description).toBe("string");
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema).toBeDefined();
      expect(typeof tool.inputSchema).toBe("object");
    }
  });

  test("inputSchema for every tool has type: object", async () => {
    const response = await client.listTools();
    for (const tool of response.tools) {
      expect((tool.inputSchema as { type?: string }).type).toBe("object");
    }
  });

  test("tools with required fields have non-empty required array", async () => {
    const response = await client.listTools();
    const toolsWithRequired = response.tools.filter(
      (t) =>
        (t.inputSchema as { required?: string[] }).required !== undefined,
    );
    for (const tool of toolsWithRequired) {
      const required = (tool.inputSchema as { required?: string[] }).required!;
      expect(Array.isArray(required)).toBe(true);
      expect(required.length).toBeGreaterThan(0);
    }
  });
});

describe("MCP server runtime", () => {
  test("documented source invocation uses its launch directory and per-call cwd", async () => {
    const root = mkdtempSync(join(tmpdir(), "stack-mcp-source-"));
    const serverDir = join(root, "server-project");
    const otherDir = join(root, "other-project");
    mkdirSync(serverDir);
    mkdirSync(otherDir);
    const config = (service: string) =>
      `[stack]\nversion = "1"\n\n[services.${service}]\nprovider = "${service}"\n`;
    writeFileSync(join(serverDir, ".stack.toml"), config("openai"));
    writeFileSync(join(otherDir, ".stack.toml"), config("anthropic"));

    const sourceClient = new Client({ name: "source-invocation-test", version: "0.0.1" });
    const sourceTransport = new StdioClientTransport({
      command: process.execPath,
      args: ["run", SERVER_SRC],
      cwd: serverDir,
      env: {
        HOME: root,
        PATH: process.env.PATH ?? "",
        STACK_NO_UPDATE_CHECK: "1",
        STACK_TELEMETRY: "0",
        DO_NOT_TRACK: "1",
      },
    });
    try {
      await sourceClient.connect(sourceTransport);
      for (const [cwd, expected] of [[undefined, "openai"], [otherDir, "anthropic"]] as const) {
        const result = (await sourceClient.callTool({
          name: "stack_list",
          arguments: { json: true, ...(cwd ? { cwd } : {}) },
        })) as { isError?: boolean; content: Array<{ text: string }> };
        expect(result.isError).toBeFalsy();
        const report = JSON.parse(result.content[0]?.text ?? "") as { services: Array<{ name: string }> };
        expect(report.services.map((service) => service.name)).toEqual([expected]);
      }
      const resources = await sourceClient.listResources();
      expect(resources.resources.map((resource) => resource.uri)).toContain("stack://current/.stack.toml");
      const resource = await sourceClient.readResource({ uri: "stack://current/.stack.toml" });
      expect(resource.contents[0]?.text).toBe(config("openai"));
    } finally {
      await sourceClient.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);

  test("stack_scan runs the bundled CLI and returns JSON, not a TTY hint", async () => {
    // The server was spawned without STACK_BIN (StdioClientTransport passes a
    // minimal env), so this also proves the @ashlr/stack dependency resolves.
    const project = mkdtempSync(join(tmpdir(), "stack-mcp-scan-"));
    try {
      writeFileSync(
        join(project, "package.json"),
        JSON.stringify({ dependencies: { "@supabase/supabase-js": "^2.45.0" } }),
      );
      const result = (await client.callTool({
        name: "stack_scan",
        arguments: { cwd: project, path: "." },
      })) as { isError?: boolean; content: Array<{ type: string; text: string }> };
      const text = result.content[0]?.text ?? "";
      expect(result.isError).toBeFalsy();
      expect(text).not.toContain("no TTY detected");
      expect(text).not.toContain("\u001b");
      const parsed = JSON.parse(text) as { hits: Array<{ provider: string }> };
      expect(parsed.hits.map((h) => h.provider)).toContain("supabase");
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  }, 20_000);

  test.each([
    {
      label: "nonexistent path",
      args: { path: "stack-mcp-scan-missing-xyz" },
      needle: "stack-mcp-scan-missing-xyz",
    },
    {
      label: "invalid confidence",
      args: { confidence: "hgih" },
      needle: 'Unknown confidence "hgih"',
    },
  ])("stack_scan reports $label as an error, not empty hits", async ({ args, needle }) => {
    const result = (await client.callTool({ name: "stack_scan", arguments: args })) as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    const text = result.content[0]?.text ?? "";
    expect(result.isError).toBe(true);
    expect(text).toContain(needle);
    expect(text).not.toContain('"hits"');
  }, 20_000);

  test.each([
    { label: "a flag as the service", name: "stack_remove", args: { service: "--all" } },
    { label: "a missing service", name: "stack_add", args: {} },
  ])("refuses $label before running the CLI", async ({ name, args }) => {
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    const text = result.content[0]?.text ?? "";
    expect(result.isError).toBe(true);
    expect(text.startsWith(`${name}: `)).toBe(true);
    expect(text).not.toContain("undefined");
  }, 20_000);

  test("a mistyped tool name gets the near miss, not a bare refusal", async () => {
    const result = (await client.callTool({ name: "stack_lsit", arguments: {} })) as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      "Unknown tool: stack_lsit. Did you mean stack_list? Call tools/list for the",
    );
  }, 20_000);
});

describe("MCP CLI completion", () => {
  test.each([
    { label: "completed success", body: 'console.log("inert"); process.exit(0);', isError: false },
    { label: "completed failure", body: 'console.log("inert"); process.exit(9);', isError: true },
    {
      label: "signal termination",
      body: 'console.log("inert"); process.kill(process.pid, "SIGTERM");',
      isError: true,
    },
  ])("$label is reported truthfully", async ({ body, isError }) => {
    const root = mkdtempSync(join(tmpdir(), "stack-mcp-completion-"));
    const fake = join(root, "stack.cjs");
    writeFileSync(fake, `${body}\n`);
    const fixtureClient = new Client({ name: "inert-completion-test", version: "0.0.1" });
    const fixtureTransport = new StdioClientTransport({
      command: "node", args: [SERVER_PATH],
      env: {
        STACK_BIN: fake, HOME: root, TMPDIR: root,
        PATH: process.env.PATH ?? "",
      },
    });
    try {
      await fixtureClient.connect(fixtureTransport);
      const result = await fixtureClient.callTool({ name: "stack_projects_list", arguments: {} });
      expect(result.isError).toBe(isError);
      expect(result.content).toEqual([{ type: "text", text: "inert" }]);
    } finally {
      await fixtureClient.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("MCP spawn failure hints", () => {
  // A non-executable STACK_BIN (a file exists but cannot be launched) reports
  // a spawn error other than ENOENT; the tool result must say what to fix.
  test.skipIf(process.platform === "win32")(
    "a non-executable STACK_BIN names it and the fix",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "stack-mcp-eacces-"));
      const fake = join(root, "stack");
      writeFileSync(fake, "not an executable\n", { mode: 0o644 });
      const fixtureClient = new Client({ name: "bad-bin-test", version: "0.0.1" });
      const fixtureTransport = new StdioClientTransport({
        command: "node",
        args: [SERVER_PATH],
        env: {
          STACK_BIN: fake, HOME: root, TMPDIR: root,
          PATH: process.env.PATH ?? "",
        },
      });
      try {
        await fixtureClient.connect(fixtureTransport);
        const result = (await fixtureClient.callTool({
          name: "stack_projects_list",
          arguments: {},
        })) as { isError?: boolean; content: Array<{ text: string }> };
        expect(result.isError).toBe(true);
        const text = result.content[0]?.text ?? "";
        expect(text).toContain("Could not run the 'stack' CLI");
        expect(text).toContain("permission denied");
        expect(text).toContain("STACK_BIN");
        expect(text).not.toContain("raw node text");
      } finally {
        await fixtureClient.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});
