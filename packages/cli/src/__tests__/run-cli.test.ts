import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCommand } from "citty";
import packageManifest from "../../package.json";
import { runCli } from "../lib/run-cli.ts";
import { CLI_ENTRY, tmpDirs } from "./_cli.ts";

const newTmp = tmpDirs();

const emptyDir = () => newTmp("stack-run-cli-");

function stack(args: string[], extraEnv: Record<string, string> = {}, preload?: string) {
  const cwd = emptyDir();
  const r = spawnSync("bun", [...(preload ? ["--preload", preload] : []), CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    // A minimal env keeps output deterministic: the child must not inherit
    // the test runner's environment (CI/TEST shape its stderr format).
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      NO_COLOR: "1",
      STACK_NO_UPDATE_CHECK: "1",
      STACK_TELEMETRY: "0",
      ...extraEnv,
    },
    timeout: 20_000,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe("command errors", () => {
  test("outside a project: one line that says to run stack init, no stack trace", () => {
    const r = stack(["list"]);
    expect(r.code).toBe(1);
    const lines = r.stderr.split("\n").filter((l) => l.trim() !== "");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("No .stack.toml at");
    expect(lines[0]).toContain("Run `stack init` first.");
    expect(r.stderr).not.toMatch(/^\s+at /m);
  });

  test("STACK_DEBUG=1 adds the stack trace", () => {
    const r = stack(["list"], { STACK_DEBUG: "1" });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Run `stack init` first.");
    expect(r.stderr).toMatch(/^\s+at /m);
  });

  test("usage errors still print usage and exit 1", () => {
    const r = stack(["info"]);
    expect(r.code).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toContain("USAGE stack info");
  });

  test("the one-line error prints before the usage block, not buried under it", async () => {
    const root = defineCommand({
      meta: { name: "stack" },
      subCommands: { list: defineCommand({ meta: { name: "list" }, run() {} }) },
    });
    const prior = process.exitCode;
    const events: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => void events.push(`usage:${a.join(" ")}`);
    try {
      await runCli(root, ["lst"], {
        stderr: (line) => void events.push(`error:${line}`),
        env: {},
      });
    } finally {
      console.log = log;
      // Bun ignores `process.exitCode = undefined`, so a failure code set by
      // runCli would leak and fail the whole `bun test` run with zero failures.
      process.exitCode = prior ?? 0;
    }
    expect(events[0]).toContain("error:");
    expect(events[0]).toMatch(/Did you mean `?stack list`?\?/);
    expect(events.slice(1).every((e) => e.startsWith("usage:"))).toBe(true);
    expect(events.length).toBeGreaterThan(1);
  });

  test("an unknown nested command exits 1 and identifies the command", () => {
    const r = stack(["templates", "definitely-not-a-stack-command"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Unknown command definitely-not-a-stack-command");
    expect(`${r.stdout}${r.stderr}`).toContain("USAGE stack templates");
  }, 25_000);

  test("an unknown command under --json reports the command as a JSON error", () => {
    const r = stack(["definitely-not-a-stack-command", "--json"]);
    expect(r.code).toBe(1);
    const parsed = JSON.parse(r.stdout) as { error: string };
    expect(parsed.error).toContain("Unknown command `definitely-not-a-stack-command`");
    expect(r.stderr).toContain("Unknown command");
  }, 25_000);

  test("a mistyped command suggests the nearest one and where to list them", () => {
    const r = stack(["statu", "--json"]);
    expect(r.code).toBe(1);
    const parsed = JSON.parse(r.stdout) as { error: string };
    expect(parsed.error).toContain("Unknown command `statu`");
    expect(parsed.error).toContain("Did you mean `stack status`?");
    expect(parsed.error).toContain("Run `stack --help` to list commands.");
  }, 25_000);

  test("an unrelated unknown command still says where to list commands", () => {
    const r = stack(["definitely-not-a-stack-command", "--json"]);
    const parsed = JSON.parse(r.stdout) as { error: string };
    expect(parsed.error).not.toContain("Did you mean");
    expect(parsed.error).toContain("Run `stack --help` to list commands.");
  }, 25_000);

  test("a usage error under --json is one JSON error on stdout, no usage text", () => {
    const r = stack(["info", "--json"]);
    expect(r.code).toBe(1);
    expect(r.stdout).not.toContain("USAGE");
    const parsed = JSON.parse(r.stdout) as { error: string };
    expect(parsed.error).toContain("Missing required positional argument: SERVICE");
    expect(parsed.error).toContain(
      "Usage: `stack info <SERVICE>`. Run `stack info --help` for details.",
    );
  });

  test("a missing positional shows the exact usage line, optional slots in brackets", () => {
    const r = stack(["clone"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Missing required positional argument: URL");
    expect(r.stderr).toContain("Usage: stack clone <URL> [DIR]."); // backticks are stripped outside CI
  }, 25_000);

  test.each([
    ["logout", "stack remove <provider>"],
    ["rotate", "stack login <provider>"],
    ["install", "stack add <provider>"],
  ])(
    "`stack %s` points at the Stack equivalent",
    (verb, fix) => {
      const r = stack([verb, "--json"]);
      expect(r.code).toBe(1);
      const parsed = JSON.parse(r.stdout) as { error: string };
      expect(parsed.error).toContain(`Unknown command \`${verb}\`. Did you mean \`${fix}\`?`);
    },
    25_000,
  );
  test("object property names are reported as unknown commands", () => {
    const r = stack(["hasOwnProperty", "--json"]);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout).error).toContain("Unknown command `hasOwnProperty`");
  });

  test("a leading --debug leaves subcommand JSON parseable", () => {
    const r = stack(["--debug", "providers", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).schema).toBe("ashlr.stack.providers/v1");
  });

  test("--version still prints the version", () => {
    const r = stack(["--version"]);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe("cold startup", () => {
  test("version options report the CLI package version", () => {
    for (const args of [["--version"], ["-v"], ["--version", "--json"]]) {
      const r = stack(args);
      expect(r.code).toBe(0);
      expect(r.stderr).toBe("");
      if (args.includes("--json")) {
        expect(JSON.parse(r.stdout).version).toBe(packageManifest.version);
      } else if (args.includes("-v")) {
        expect(r.stdout.split("\n")[0]).toBe(`stack ${packageManifest.version}`);
      } else {
        expect(r.stdout.trim()).toBe(packageManifest.version);
      }
    }
  }, 65_000);

  test("version forms never load command modules", () => {
    const preload = join(emptyDir(), "reject-commands.ts");
    writeFileSync(
      preload,
      `import { plugin } from "bun";
plugin({
  name: "reject-command-loads",
  setup(build) {
    build.onLoad({ filter: /[/\\\\]commands[/\\\\].*\\.ts$/ }, (args) => {
      throw new Error("Unexpected command module: " + args.path);
    });
  },
});`,
    );
    for (const args of [["--version"], ["-v"], ["--version", "--json"]]) {
      const r = stack(args, {}, preload);
      expect(r.stderr).toBe("");
      expect(r.code).toBe(0);
      if (args.includes("--json")) {
        expect(JSON.parse(r.stdout).version).toMatch(/^\d+\.\d+\.\d+$/);
      } else {
        expect(r.stdout).toMatch(/\d+\.\d+\.\d+/);
      }
    }
    // Prove the guard is active when a command is actually selected.
    const selected = stack(["list"], {}, preload);
    expect(selected.code).not.toBe(0);
    expect(selected.stderr).toContain("Unexpected command module:");
  }, 20_000);

  test("version completes within a generous cold-start budget", () => {
    // Include process creation and module loading. This is a regression ceiling,
    // not a microbenchmark: allow substantial headroom for shared CI runners.
    const start = performance.now();
    const r = stack(["--version"]);
    const durationMs = performance.now() - start;
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    expect(durationMs).toBeLessThan(5_000);
  });
});

describe("unexpected raw errors", () => {
  // runCli reports failure by setting process.exitCode. Left set, it becomes the
  // exit status of the whole `bun test` process and fails CI with zero failed tests.
  let savedExitCode: typeof process.exitCode;
  beforeEach(() => {
    savedExitCode = process.exitCode;
  });
  afterEach(() => {
    process.exitCode = savedExitCode ?? 0;
  });

  const failing = (err: Error) =>
    defineCommand({
      meta: { name: "stack" },
      subCommands: {
        boom: defineCommand({
          meta: { name: "boom" },
          run() {
            throw err;
          },
        }),
      },
    });
  const run = async (err: Error, argv = ["boom"]) => {
    const lines: string[] = [];
    const code = await runCli(failing(err), argv, { stderr: (l) => lines.push(l), env: {} });
    return { code, text: lines.join("\n") };
  };

  test("a raw fs error becomes what/why/fix, with no node text or trace", async () => {
    const err = Object.assign(new Error("EACCES: permission denied, open '/p/f'"), {
      code: "EACCES",
      path: "/p/f",
      syscall: "open",
    });
    const { code, text } = await run(err);
    expect(code).toBe(1);
    expect(text).toContain("Cannot access /p/f: permission denied.");
    expect(text).toContain("chmod");
    expect(text).not.toMatch(/^\s+at /m);
  });

  test("a missing spawned binary says to install it, not 'Cannot read'", async () => {
    const err = Object.assign(new Error("spawn phantom ENOENT"), {
      code: "ENOENT",
      syscall: "spawn phantom",
      path: "phantom",
    });
    const { code, text } = await run(err);
    expect(code).toBe(1);
    expect(text).toContain("Could not run `phantom`");
    expect(text).toContain("not installed or not on PATH");
    expect(text).not.toMatch(/^\s+at /m);
  });

  test("an aborted request gets a retry line, not a DOMException dump", async () => {
    const err = Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
    const { text } = await run(err);
    expect(text).toContain("timed out or was aborted");
    expect(text).not.toMatch(/^\s+at /m);
  });

  test("an internal TypeError keeps its message and is called a Stack bug", async () => {
    const { text } = await run(new TypeError("cannot read properties of undefined"));
    expect(text).toContain("cannot read properties of undefined");
    expect(text).toContain("Stack bug");
    expect(text).toContain("--debug");
    expect(text).not.toMatch(/^\s+at /m);
  });

  test("--debug keeps the stack trace", async () => {
    const { text } = await run(new Error("kaboom"), ["boom", "--debug"]);
    expect(text).toContain("kaboom");
    expect(text).toMatch(/^\s+at /m);
  });
});
