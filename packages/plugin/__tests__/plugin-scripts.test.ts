/**
 * Contract tests for the two scripts the Claude Code plugin runs on every
 * session: the SessionStart notice hook and the MCP launcher. Both are
 * exercised as real `node` subprocesses, the way Claude Code invokes them.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { countServices, noticeFor } from "../hooks/session-start.mjs";

const pluginRoot = resolve(import.meta.dir, "..");
const hook = join(pluginRoot, "hooks", "session-start.mjs");
const launcher = join(pluginRoot, "scripts", "mcp-entrypoint.mjs");
const posixOnly = test.skipIf(process.platform === "win32");

const temps: string[] = [];
function tempDir(): string {
  // Node reports the realpath of the main module, so compare against it.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "stack-plugin-")));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("session-start notice", () => {
  test("counts one service per [services.<name>] table, ignoring sub-tables", () => {
    // Legacy single-file configs carry `[services.<name>.meta]` sub-tables.
    const text = [
      "[stack]",
      'version = "1"',
      "",
      "[services.supabase]",
      'provider = "supabase"',
      "",
      "[services.supabase.meta]",
      'org = "x"',
      "",
      '[services."my.svc"]  # quoted names may contain dots',
      'provider = "neon"',
    ].join("\n");
    expect(countServices(text)).toBe(2);
    expect(noticeFor(text)).toBe(
      "[ashlr-stack] .stack.toml detected (2 services). Run /stack:status for an overview.\n",
    );
  });

  test("counts service sections in a CRLF stack file and uses the singular", () => {
    const text = '[stack]\r\nversion = "1"\r\n\r\n[services.openai]\r\nprovider = "openai"\r\n';
    expect(noticeFor(text)).toContain("(1 service)");
  });

  test("stays silent when the file declares no services", () => {
    expect(noticeFor('[stack]\nversion = "1"\n')).toBe("");
    expect(noticeFor("")).toBe("");
    // A key that merely mentions services is not a table header.
    expect(noticeFor('notes = "[services.fake]"\n')).toBe("");
  });

  test("prints the notice from the project directory and exits 0", () => {
    const cwd = tempDir();
    writeFileSync(join(cwd, ".stack.toml"), '[stack]\nversion = "1"\n\n[services.github]\nprovider = "github"\n');
    const run = spawnSync("node", [hook], { cwd, encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(
      "[ashlr-stack] .stack.toml detected (1 service). Run /stack:status for an overview.\n",
    );
  });

  test("prints nothing outside a Stack project and still exits 0", () => {
    const run = spawnSync("node", [hook], { cwd: tempDir(), encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe("");
  });
});

/**
 * Build an isolated launcher layout: `<root>/plugin/scripts/mcp-entrypoint.mjs`
 * with an optional `<root>/mcp/src/server.ts`, plus a bin dir holding `node`
 * and any fake commands. PATH is limited to that bin dir and the system dirs
 * so a globally installed `ashlr-stack-mcp` or `bun` cannot leak in.
 */
function launcherSandbox(opts: { source?: boolean; fakes?: Record<string, string> }) {
  const root = tempDir();
  mkdirSync(join(root, "plugin", "scripts"), { recursive: true });
  const entry = join(root, "plugin", "scripts", "mcp-entrypoint.mjs");
  copyFileSync(launcher, entry);
  if (opts.source) {
    mkdirSync(join(root, "mcp", "src"), { recursive: true });
    writeFileSync(join(root, "mcp", "src", "server.ts"), "");
  }
  const bin = join(root, "bin");
  mkdirSync(bin);
  symlinkSync(nodePath(), join(bin, "node"));
  for (const [name, body] of Object.entries(opts.fakes ?? {})) {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  }
  const run = () =>
    spawnSync(join(bin, "node"), [entry], {
      encoding: "utf8",
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root },
    });
  return { root, run };
}

function nodePath(): string {
  const which = spawnSync("sh", ["-c", "command -v node"], { encoding: "utf8" });
  return which.stdout.trim();
}

describe("MCP launcher", () => {
  posixOnly("prefers ashlr-stack-mcp on PATH and passes its exit code through", () => {
    const { run } = launcherSandbox({
      source: true,
      fakes: {
        "ashlr-stack-mcp": 'echo "global server $#"; exit 7',
        bun: 'echo "bun should not run"; exit 1',
      },
    });
    const result = run();
    expect(result.stdout).toBe("global server 0\n");
    expect(result.status).toBe(7);
  });

  posixOnly("falls back to bun on the checkout's server source", () => {
    const { root, run } = launcherSandbox({ source: true, fakes: { bun: 'echo "bun $1"; exit 3' } });
    const result = run();
    expect(result.stdout).toBe(`bun ${join(root, "mcp", "src", "server.ts")}\n`);
    expect(result.status).toBe(3);
  });

  posixOnly("exits 127 with an install hint when no server can be found", () => {
    const { run } = launcherSandbox({});
    const result = run();
    expect(result.status).toBe(127);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("could not find ashlr-stack-mcp");
    expect(result.stderr).toContain("npm i -g ashlr-stack-mcp");
  });

  posixOnly("exits 127 when the server command cannot be spawned", () => {
    // On PATH per `which`, but not executable as a program: spawn fails.
    const { root, run } = launcherSandbox({});
    const fake = join(root, "bin", "ashlr-stack-mcp");
    writeFileSync(fake, "#!/nonexistent/interpreter\n");
    chmodSync(fake, 0o755);
    const result = run();
    expect(result.status).toBe(127);
  });
});
