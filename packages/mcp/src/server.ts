/**
 * ashlr-stack MCP server.
 *
 * Exposes every major `stack` CLI command as an MCP tool, plus the current
 * project's .stack.toml as an MCP resource so Claude can read it without a
 * tool call. Keeps the server thin — all behaviour lives in the CLI.
 *
 * No shebang on purpose: with `#!` on the entry, Bun 1.3's bundler emitted the
 * SDK's types.js (every zod protocol schema) twice into dist/server.js, and
 * both copies were built on every server start. `bun run src/server.ts` runs
 * the source; the build script gives dist/server.js its node shebang.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { describeFsFailure, isEnoent } from "../../core/src/errors.ts";
import { windowsGitBash } from "../../core/src/phantom-process.ts";
import { planToolCall, unknownToolMessage } from "./cwd.ts";
import { runCatalogTool } from "./local-tools.ts";
import { compactJsonOutput } from "./output.ts";
import { resolveResource } from "./resources.ts";
import { planStackLaunch, readServerVersion, resolveStackCommand } from "./stack-bin.ts";
import { TOOLS } from "./tools.ts";

// Resolved on the first spawn, not at startup: the lookup is a sync
// require.resolve walk plus a package.json read and stat, and a session that
// only lists tools or calls the in-process catalog tools never spawns `stack`.
let stackCommand: ReturnType<typeof resolveStackCommand> | undefined;

async function runStack(
  args: string[],
  cwd: string | undefined,
): Promise<{ stdout: string; stderr: string; code: number }> {
  stackCommand ??= resolveStackCommand();
  const stack = stackCommand;
  // Loaded here, not at startup: child_process (with net, dgram and the
  // streams) is only needed once a tool call falls back to the CLI.
  const { spawn } = await import("node:child_process");
  return new Promise((resolve) => {
    const launch = planStackLaunch(stack, {
      platform: process.platform,
      commandExists: existsSync(stack.command),
      bash: windowsGitBash(),
    });
    const child = spawn(launch.command, [...launch.argsPrefix, ...args], {
      // A project-scoped tool's validated `cwd` (realpath); otherwise inherit
      // the server's own working directory.
      cwd,
      env: { ...process.env, ...(cwd ? { PWD: cwd } : {}), NO_COLOR: "1", CI: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      // `stack` on Windows is usually stack.cmd. CreateProcess skips PATHEXT.
      shell: launch.shell,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      // Surface PATH/spawn failures as a structured text result rather than
      // rejecting — the MCP caller gets a clear "is `stack` on your PATH?"
      // hint instead of an opaque tool-execution error.
      const reason = describeFsFailure(err);
      const hint = isEnoent(err)
        ? `Could not run the 'stack' CLI (${stack.command}). Reinstall ashlr-stack-mcp (it depends on @ashlr/stack), install @ashlr/stack globally, or set STACK_BIN to an absolute path.`
        : `Could not run the 'stack' CLI at ${stack.command} (${(err as NodeJS.ErrnoException).code ?? "unknown error"}${reason ? `: ${reason}` : ""}). Check that it is executable, or set STACK_BIN to a working stack binary.`;
      resolve({ stdout: "", stderr: hint, code: 127 });
    });
    child.on("close", (code, signal) =>
      resolve({ stdout, stderr, code: signal || code === null ? 1 : code }),
    );
  });
}

const server = new Server(
  { name: "ashlr-stack", version: readServerVersion() },
  { capabilities: { tools: {}, resources: {} } },
);

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const tool = TOOLS.find((t) => t.name === request.params.name);
  if (!tool) {
    return {
      content: [
        {
          type: "text",
          text: unknownToolMessage(
            request.params.name,
            TOOLS.map((t) => t.name),
          ),
        },
      ],
      isError: true,
    };
  }
  const input = (request.params.arguments ?? {}) as Record<string, unknown>;
  const plan = planToolCall(tool, input);
  if (!plan.ok) {
    return { content: [{ type: "text", text: plan.error }], isError: true };
  }
  const { args, cwd } = plan;
  // JSON catalog reads run in-process — see local-tools.ts. Everything else
  // spawns `stack`, including non-JSON forms and any call with side effects.
  const { stdout, stderr, code } =
    (await runCatalogTool(tool.name, input, cwd)) ?? (await runStack(args, cwd));
  const body =
    compactJsonOutput(stdout, args) + (stderr.trim() ? `\n\n[stderr]\n${stderr.trim()}` : "");
  return {
    content: [{ type: "text", text: body || `(stack ${args.join(" ")} exit ${code})` }],
    isError: code !== 0,
  };
});

// ---------------------------------------------------------------------------
// Resources — let Claude read .stack.toml without a tool call
// ---------------------------------------------------------------------------

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  const resources: Array<{
    uri: string;
    name: string;
    description: string;
    mimeType: string;
  }> = [];
  const cwd = process.cwd();
  if (existsSync(join(cwd, ".stack.toml"))) {
    resources.push({
      uri: "stack://current/.stack.toml",
      name: ".stack.toml (this project)",
      description:
        "Project configuration text when the file exists in server cwd; Git commit state is not verified and reads are not redacted.",
      mimeType: "application/toml",
    });
  }
  if (existsSync(join(cwd, ".stack.local.toml"))) {
    resources.push({
      uri: "stack://current/.stack.local.toml",
      name: ".stack.local.toml (local instance)",
      description:
        "Local instance data when the file exists in server cwd; inspect contents and project ignore rules before exposing raw text.",
      mimeType: "application/toml",
    });
  }
  if (existsSync(join(cwd, ".mcp.json"))) {
    resources.push({
      uri: "stack://current/.mcp.json",
      name: ".mcp.json (MCP wiring)",
      description:
        "MCP configuration text when the file exists in server cwd; client loading and usable credentials are not verified.",
      mimeType: "application/json",
    });
  }
  return { resources };
});

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const uri = request.params.uri;
  const { rel, path } = resolveResource(uri, process.cwd());
  const text = readFileSync(path, "utf-8");
  return {
    contents: [
      {
        uri,
        mimeType: rel.endsWith(".json") ? "application/json" : "application/toml",
        text,
      },
    ],
  };
});

const transport = new StdioServerTransport();
// The SDK transport does not treat stdin EOF as a disconnect. Once the host
// goes away, close the protocol and exit even if other work holds the loop open.
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await server.close();
  } finally {
    process.exit(0);
  }
}
process.stdin.once("end", shutdown);
process.stdin.once("close", shutdown);
await server.connect(transport);
