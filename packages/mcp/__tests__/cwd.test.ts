/**
 * Project-scoped tools take an optional absolute `cwd` so an MCP server started
 * outside the project (Claude Desktop, a global Cursor config) can still
 * target it. Unit tests cover argv/cwd planning and validation; the stdio
 * test starts the real server in directory A and drives a project in B.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { acceptsCwd, planToolCall, resolveToolCwd, unknownToolMessage } from "../src/cwd.ts";
import { CWD_INPUT, TOOLS } from "../src/tools.ts";
import { withFixturePath } from "./_fixture-env.ts";

const SERVER_SRC = join(import.meta.dir, "..", "src", "server.ts");
const CLI_SRC = join(import.meta.dir, "..", "..", "cli", "src", "index.ts");

const PROJECT_SCOPED = [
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
  "stack_deps",
  "stack_recommend",
  "stack_apply",
];

function tool(name: string) {
  const def = TOOLS.find((t) => t.name === name);
  if (!def) throw new Error(`missing tool ${name}`);
  return def;
}

let root: string;
let serverDir: string; // A: where the MCP server runs
let projectDir: string; // B: the project the agent targets
let initDir: string; // C: an empty directory stack_init scaffolds into
let spacedDir: string; // D: a project whose path contains spaces
let client: Client;

const SERVICE_TOML =
  '[stack]\nversion = "1"\n\n[services.openai]\nprovider = "openai"\nsecrets = ["OPENAI_API_KEY"]\n';

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "stack-mcp-cwd-")));
  serverDir = join(root, "a-server");
  projectDir = join(root, "b-project");
  initDir = join(root, "c-init");
  spacedDir = join(root, "d project with spaces");
  const home = join(root, "home");
  const bin = join(root, "bin");
  for (const d of [serverDir, projectDir, initDir, spacedDir, home, bin]) mkdirSync(d, { recursive: true });
  writeFileSync(join(projectDir, ".stack.toml"), SERVICE_TOML);
  writeFileSync(join(spacedDir, ".stack.toml"), SERVICE_TOML);
  writeFileSync(join(projectDir, ".stack.local.toml"), '[stack]\nproject_id = "stk_cwd00001"\n');
  writeFileSync(join(root, "a-file"), "not a directory\n");
  symlinkSync(projectDir, join(root, "b-link"));

  const cwdLog = join(root, "command-cwd");
  const launcher = join(bin, process.platform === "win32" ? "stack.cjs" : "stack");
  if (process.platform === "win32") {
    // pwd -P is a shell builtin. Record the spawn cwd, then run the CLI.
    writeFileSync(
      launcher,
      'const fs = require("node:fs");\nconst { spawnSync } = require("node:child_process");\nfs.writeFileSync(process.env.STACK_CWD_LOG, process.cwd());\nconst child = spawnSync(process.execPath, [process.env.STACK_CLI, ...process.argv.slice(2)], { stdio: "inherit", env: process.env, cwd: process.cwd() });\nprocess.exit(child.status === null ? 1 : child.status);\n',
    );
  } else {
    writeFileSync(launcher, `#!/bin/sh\npwd -P > "${cwdLog}"\nexec "${process.execPath}" "${CLI_SRC}" "$@"\n`);
    chmodSync(launcher, 0o755);
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_SRC],
    cwd: serverDir,
    env: withFixturePath(
      {
        HOME: home,
        STACK_BIN: launcher,
        STACK_CWD_LOG: cwdLog,
        STACK_CLI: CLI_SRC,
        STACK_NO_UPDATE_CHECK: "1",
        STACK_TELEMETRY: "0",
        DO_NOT_TRACK: "1",
      },
      [dirname(process.execPath)],
    ),
  });
  client = new Client({ name: "cwd-test", version: "0.0.1" });
  await client.connect(transport);
}, 15_000);

afterAll(async () => {
  try {
    await client.close();
  } catch {
    // best-effort
  }
  rmSync(root, { recursive: true, force: true });
});

describe("cwd input: catalog", () => {
  test("exactly the project-scoped tools declare cwd", () => {
    expect(TOOLS.filter(acceptsCwd).map((t) => t.name)).toEqual(PROJECT_SCOPED);
  });

  test("cwd is optional and shares one schema", () => {
    for (const name of PROJECT_SCOPED) {
      const def = tool(name);
      expect(def.inputSchema.properties.cwd).toBe(CWD_INPUT);
      expect(def.inputSchema.required ?? []).not.toContain("cwd");
    }
  });

  test("cwd never reaches the stack argv", () => {
    for (const name of PROJECT_SCOPED) {
      const def = tool(name);
      const input = { service: "openai", platform: "vercel", recipe_id: "r1", query: "q", cwd: projectDir };
      expect(def.cliArgs(input).join(" ")).not.toContain(projectDir);
    }
  });
});

describe("cwd input: planning and validation", () => {
  test("no cwd keeps the server's working directory", () => {
    expect(planToolCall(tool("stack_list"), { json: true })).toEqual({
      ok: true,
      args: ["list", "--json"],
      cwd: undefined,
    });
  });

  test("an absolute directory becomes the spawn cwd, argv unchanged", () => {
    expect(planToolCall(tool("stack_info"), { service: "openai", json: true, cwd: projectDir })).toEqual({
      ok: true,
      args: ["info", "openai", "--json"],
      cwd: projectDir,
    });
  });

  test("the cwd is resolved through symlinks and dot segments", () => {
    expect(resolveToolCwd(tool("stack_list"), { cwd: join(root, "b-link") })).toEqual({ cwd: projectDir });
    expect(resolveToolCwd(tool("stack_list"), { cwd: `${serverDir}/../b-project/.` })).toEqual({
      cwd: projectDir,
    });
  });

  test.each([
    { label: "a relative path", cwd: "b-project", needle: "must be an absolute path" },
    { label: "a dot path", cwd: ".", needle: "must be an absolute path" },
    { label: "an empty string", cwd: "", needle: "must be an absolute path" },
    { label: "a missing directory", cwd: "/nonexistent/stack-mcp-cwd-xyz", needle: "does not exist" },
    { label: "a NUL byte", cwd: "/tmp/\u0000x", needle: "does not exist or cannot be resolved" },
  ])("rejects $label", ({ cwd, needle }) => {
    const plan = planToolCall(tool("stack_list"), { cwd });
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      expect(plan.error.startsWith("stack_list: ")).toBe(true);
      expect(plan.error).toContain(needle);
    }
  });

  test("rejects a file", () => {
    const plan = planToolCall(tool("stack_doctor"), { cwd: join(root, "a-file") });
    expect(plan).toEqual({
      ok: false,
      error: expect.stringContaining("is not a directory. Pass the project folder, not a file inside it."),
    });
  });

  test("each cwd refusal says what to pass instead", () => {
    const fix = (cwd: unknown, name = "stack_list") => {
      const plan = planToolCall(tool(name), { cwd });
      return plan.ok ? "" : plan.error;
    };
    expect(fix("b-project")).toContain(
      'Pass the project\'s full path, for example "/home/me/my-app".',
    );
    expect(fix("/nonexistent/stack-mcp-cwd-xyz")).toContain(
      'Check the path, or omit "cwd" to use the server\'s working directory.',
    );
    const unscoped = TOOLS.find((t) => !acceptsCwd(t));
    if (unscoped) expect(fix(projectDir, unscoped.name)).toContain('Call it again without "cwd".');
  });

  test("an unknown tool suggests the near miss and tools/list", () => {
    const names = TOOLS.map((t) => t.name);
    expect(unknownToolMessage("stack_lsit", names)).toBe(
      `Unknown tool: stack_lsit. Did you mean stack_list? Call tools/list for the ${names.length} available tools.`,
    );
    expect(unknownToolMessage("totally_unrelated_tool", names)).toBe(
      `Unknown tool: totally_unrelated_tool. Call tools/list for the ${names.length} available tools.`,
    );
  });

  test("rejects a non-string cwd", () => {
    const plan = planToolCall(tool("stack_deps"), { cwd: 42 });
    expect(plan).toEqual({ ok: false, error: 'stack_deps: argument "cwd" must be a string.' });
  });

  test("rejects cwd on a tool that is not project-scoped instead of ignoring it", () => {
    for (const name of TOOLS.filter((t) => !acceptsCwd(t)).map((t) => t.name)) {
      const plan = planToolCall(tool(name), { cwd: projectDir });
      expect(plan).toEqual({
        ok: false,
        error: expect.stringContaining(`${name}: argument "cwd" is not supported by this tool`),
      });
    }
  });

  test("existing argument validation still runs first", () => {
    expect(planToolCall(tool("stack_remove"), { service: "--all", cwd: projectDir })).toEqual({
      ok: false,
      error: expect.stringContaining('must not start with "-"'),
    });
  });
});

type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> };

async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

describe("cwd input: stdio server started in another directory", () => {
  test.each(TOOLS)("$name refuses invalid cwd through tools/call", async (def) => {
    const required = Object.fromEntries(
      (def.inputSchema.required ?? []).map((key) => [key, "example"]),
    );
    const result = await call(def.name, { ...required, cwd: "relative" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(`${def.name}: argument "cwd"`);
    expect(result.content[0]?.text).toContain(
      acceptsCwd(def) ? "must be an absolute path" : "is not supported by this tool",
    );
  });

  test.each([
    { name: "stack_scan", args: { path: "../a-server" } },
    { name: "stack_import", args: { from: "../a-server/.env" } },
    { name: "stack_apply", args: { recipe_id: "../outside" } },
  ])("$name refuses project escapes through tools/call", async ({ name, args }) => {
    const result = await call(name, { ...args, cwd: projectDir });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toStartWith(`${name}: argument`);
    expect(result.content[0]?.text).toMatch(/inside the project directory|filename stem/);
  });

  test("stack_list without cwd sees the server's directory (no project there)", async () => {
    const result = await call("stack_list", { json: true });
    expect(result.content[0]?.text ?? "").not.toContain('"openai"');
  }, 20_000);

  test("stack_list with cwd targets the project directory", async () => {
    const result = await call("stack_list", { json: true, cwd: projectDir });
    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(result.content[0]?.text ?? "") as {
      schema: string;
      services: Array<{ name: string }>;
    };
    expect(parsed.schema).toBe("ashlr.stack.list/v1");
    expect(parsed.services.map((s) => s.name)).toEqual(["openai"]);
  }, 20_000);

  test("a cwd containing spaces reaches the invoked command intact", async () => {
    // Human-format stack_env_show still spawns the CLI; the launcher records its spawn cwd.
    await call("stack_env_show", { cwd: spacedDir });
    expect(readFileSync(join(root, "command-cwd"), "utf8").trimEnd()).toBe(spacedDir);
    // Human-format stack_deps is rendered in-process from the same directory.
    const result = await call("stack_deps", { cwd: spacedDir });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]?.text ?? "").toContain("OpenAI");
  }, 20_000);

  test("stack_status json with cwd reports the project's config, not the server's", async () => {
    const result = await call("stack_status", { json: true, cwd: projectDir });
    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(result.content[0]?.text ?? "") as {
      schema: string;
      config: { present: boolean; project_id: string | null };
      services: Array<{ name: string }>;
    };
    expect(parsed.schema).toBe("ashlr.stack.status/v1");
    expect(parsed.config.present).toBe(true);
    expect(parsed.config.project_id).toBe("stk_cwd00001");
    expect(parsed.services.map((s) => s.name)).toEqual(["openai"]);
  }, 20_000);

  test("stack_deps json with cwd reads the project's graph", async () => {
    const result = await call("stack_deps", { json: true, cwd: projectDir });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]?.text ?? "").toContain("openai");
  }, 20_000);

  test("stack_status json with cwd reports the project's .stack.toml", async () => {
    const result = await call("stack_status", { json: true, cwd: projectDir });
    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(result.content[0]?.text ?? "") as {
      schema: string;
      config: { present: boolean };
      services: Array<{ name: string }>;
    };
    expect(parsed.schema).toBe("ashlr.stack.status/v1");
    expect(parsed.config.present).toBe(true);
    expect(parsed.services.map((s) => s.name)).toEqual(["openai"]);
  }, 20_000);

  test("cwd on a global tool gets its own refusal, not a generic unknown-argument one", async () => {
    // validateToolInput's unknown-argument check used to answer first, so the
    // dedicated message (and the unit test asserting it) never fired.
    const result = await call("stack_providers", { cwd: projectDir });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text ?? "").toContain(
      'stack_providers: argument "cwd" is not supported by this tool',
    );
  }, 20_000);

  test("stack_init with cwd writes .stack.toml there, not in the server's directory", async () => {
    const result = await call("stack_init", { cwd: initDir });
    expect(result.isError).toBeFalsy();
    expect(existsSync(join(initDir, ".stack.toml"))).toBe(true);
    expect(existsSync(join(serverDir, ".stack.toml"))).toBe(false);
    expect(readFileSync(join(projectDir, ".stack.toml"), "utf8")).toBe(SERVICE_TOML);
  }, 20_000);

  test.each([
    { label: "a relative path", cwd: () => "b-project", needle: "must be an absolute path" },
    { label: "a file", cwd: () => join(root, "a-file"), needle: "is not a directory" },
  ])("$label as cwd is an isError result and runs nothing", async ({ cwd, needle }) => {
    const result = await call("stack_list", { json: true, cwd: cwd() });
    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? "";
    expect(text.startsWith("stack_list: ")).toBe(true);
    expect(text).toContain(needle);
  }, 20_000);
});
