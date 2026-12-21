import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { writeShimmedExecutable } from "../../../core/src/__tests__/_harness.ts";

import { execFailureNote, shouldRelaySignal } from "../commands/exec.ts";
import { CLI_ENTRY, tmpDirs } from "./_cli.ts";

const unixDescribe = process.platform === "win32" ? describe.skip : describe;
// Subprocess CLI tests can exceed Bun's 5s default under CI or host contention.
setDefaultTimeout(30_000);

const tmp = tmpDirs();

unixDescribe("shared executable fixture", () => {
  test("executes a linked mjs target with literal arguments", () => {
    const dir = tmp("stack-shim-js-");
    const script = `#!${process.execPath}\nconsole.log(JSON.stringify(process.argv.slice(2)));\n`;
    const executable = writeShimmedExecutable(dir, "locus", script, "mjs");
    expect(lstatSync(executable).isSymbolicLink()).toBe(true);
    expect(readlinkSync(executable)).toBe(join(dir, "locus.mjs"));
    if (process.platform !== "win32")
      expect(statSync(join(dir, "locus.mjs")).mode & 0o777).toBe(0o700);
    const args = ["a b", 'quote"and\\slash', "line\nbreak", "$(literal)"];
    const result = spawnSync(
      process.platform === "win32" ? process.execPath : executable,
      process.platform === "win32" ? [join(dir, "locus.mjs"), ...args] : args,
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(args);
  });

  test("installs a shell fixture and falls back to a direct executable", () => {
    const dir = tmp("stack-shim-shell-");
    const script = '#!/bin/sh\nprintf "%s\\n" "$@"\n';
    const linked = writeShimmedExecutable(dir, "phantom", script);
    expect(lstatSync(linked).isSymbolicLink()).toBe(true);
    expect(readlinkSync(linked)).toBe(join(dir, "phantom.sh"));
    const fallback = join(dir, "other");
    writeFileSync(fallback, "old"); // Existing destination forces symlinkSync to fail.
    expect(writeShimmedExecutable(dir, "other", script)).toBe(fallback);
    expect(lstatSync(fallback).isFile()).toBe(true);
    expect(readFileSync(fallback, "utf8")).toBe(script);
    if (process.platform !== "win32") expect(statSync(fallback).mode & 0o777).toBe(0o700);
    const shellArgs = ["literal argument", "$(literal)"];
    const bash = "C:\\Program Files\\Git\\bin\\bash.exe";
    const result =
      process.platform === "win32"
        ? spawnSync(bash, [fallback, ...shellArgs], { encoding: "utf8" })
        : spawnSync(fallback, shellArgs, { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("literal argument\n$(literal)\n");
  });
});

/** A `phantom` that answers --version and runs `exec -- cmd` directly. */
function fakePhantomDir(): string {
  const dir = tmp("stack-exec-phantom-");
  writeShimmedExecutable(
    dir,
    "phantom",
    `#!/bin/sh
case "$1" in
  --version) echo "phantom fake 0.0.1" ;;
  exec) shift; [ "$1" = "--" ] && shift; exec "$@" ;;
  *) exit 0 ;;
esac
`,
  );
  return dir;
}

function runExec(args: string[], cwd: string) {
  const r = spawnSync(process.execPath, [CLI_ENTRY, "exec", ...args], {
    cwd,
    encoding: "utf8",
    timeout: 20_000,
    env: {
      ...process.env,
      NO_COLOR: "1",
      STACK_NO_UPDATE_CHECK: "1",
      STACK_TELEMETRY: "0",
      STACK_NO_TELEMETRY: "1",
      PATH: `${fakePhantomDir()}${delimiter}${process.env.PATH ?? ""}`,
    },
  });
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", code: r.status ?? 0 };
}

unixDescribe("stack exec stdout", () => {
  test("stdout carries only the wrapped command's output", () => {
    const cwd = tmp("stack-exec-proj-");
    writeFileSync(join(cwd, ".stack.toml"), '[stack]\nversion = "1"\n');
    const r = runExec(["--", "sh", "-c", "echo PAYLOAD"], cwd);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("PAYLOAD\n");
  });

  test("forwards child flags with and without a separator", () => {
    const cwd = tmp("stack-exec-flags-");
    writeFileSync(join(cwd, ".stack.toml"), '[stack]\nversion = "1"\n');
    // GNU coreutils echo answers --help/--version itself, so echo the last
    // argument through sh to see exactly what the child received.
    const echoLast = ["sh", "-c", 'printf "%s\n" "$1"', "sh"];
    for (const args of [
      ["--", ...echoLast, "--help"],
      [...echoLast, "--dry-run"],
      [...echoLast, "--help"],
      [...echoLast, "--version"],
      [...echoLast, "--ashlr-handshake"],
    ]) {
      const r = runExec(args, cwd);
      expect(r.code).toBe(0);
      expect(r.stdout.trim()).toBe(args.at(-1)!);
    }
  });

  test("errors go to stderr, not stdout", () => {
    const cwd = tmp("stack-exec-noconf-");
    const r = runExec(["--", "true"], cwd);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/No \.stack\.toml at \S+\. Run `stack init` first\./);
  });

  test("bare stack exec says a command is missing, even without a project or Phantom", () => {
    // It used to answer with "run stack init" or the Phantom install hint.
    const cwd = tmp("stack-exec-bare-");
    const r = spawnSync(process.execPath, [CLI_ENTRY, "exec"], {
      cwd,
      encoding: "utf8",
      env: { HOME: cwd, NO_COLOR: "1", STACK_TELEMETRY: "0", PATH: dirname(process.execPath) },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      "Nothing to run: no command was given. Example: `stack exec -- npm run dev`.",
    );
    expect(r.stderr).not.toContain("Phantom");
  });
});

unixDescribe("stack exec exit status", () => {
  function project(): string {
    const cwd = tmp("stack-exec-sig-");
    writeFileSync(join(cwd, ".stack.toml"), '[stack]\nversion = "1"\n');
    return cwd;
  }

  test("a non-zero exit code passes through, credited to the command", () => {
    const r = runExec(["--", "sh", "-c", "exit 3"], project());
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("[stack exec] `sh -c exit 3` exited 3; its output above says why.");
    // The status is the command's; it used to read "phantom exec exited 3".
    expect(r.stderr).not.toContain("phantom exec exited");
  });

  test("a command that is not installed says so and how to retry", () => {
    const r = runExec(["--", "stack-no-such-command-xyz", "--flag"], project());
    expect(r.code).toBe(127);
    expect(r.stderr).toContain(
      "`stack-no-such-command-xyz` was not found (exit 127). Check the spelling, or install it and make sure it is on PATH, then run `stack exec -- stack-no-such-command-xyz --flag` again.",
    );
  });

  test("a command killed by a signal is not reported as success", () => {
    const r = runExec(["--", "sh", "-c", "kill -9 $$"], project());
    // 128 + SIGKILL(9), the shell convention; it used to exit 0.
    expect(r.code).toBe(137);
    expect(r.stderr).toContain("killed by SIGKILL");
  });

  test("SIGTERM to stack exec reaches the wrapped command", async () => {
    const cwd = project();
    const pidFile = join(cwd, "wrapped.pid");
    const started = join(cwd, "started");
    const script = 'echo $$ > "$1"; touch "$2"; exec sleep 30';
    const child = spawn(
      process.execPath,
      [CLI_ENTRY, "exec", "--", "sh", "-c", script, "_", pidFile, started],
      {
        cwd,
        stdio: "ignore",
        env: {
          ...process.env,
          NO_COLOR: "1",
          STACK_NO_UPDATE_CHECK: "1",
          STACK_TELEMETRY: "0",
          STACK_NO_TELEMETRY: "1",
          PATH: `${fakePhantomDir()}${delimiter}${process.env.PATH ?? ""}`,
        },
      },
    );
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
      child.on("close", (code, signal) => resolve({ code, signal })),
    );
    // Signal only once the wrapped command is running (stack is waiting on it).
    const startDeadline = Date.now() + 20_000;
    while (!existsSync(started) && Date.now() < startDeadline) await Bun.sleep(50);
    expect(existsSync(started)).toBe(true);
    const wrappedPid = Number(readFileSync(pidFile, "utf8").trim());
    expect(wrappedPid).toBeGreaterThan(0);
    child.kill("SIGTERM");
    const result = await exited;
    // stack waits for the wrapped command and reports 128 + SIGTERM(15).
    expect(result).toEqual({ code: 143, signal: null });
    const reapDeadline = Date.now() + 5_000;
    let alive = true;
    while (alive && Date.now() < reapDeadline) {
      try {
        process.kill(wrappedPid, 0);
        await Bun.sleep(25);
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
  }, 30_000);
});

describe("stack exec on a terminal", () => {
  test("Ctrl-C and hangup are not relayed on a terminal; TERM always is", () => {
    expect(shouldRelaySignal("SIGINT", true)).toBe(false);
    expect(shouldRelaySignal("SIGHUP", true)).toBe(false);
    expect(shouldRelaySignal("SIGTERM", true)).toBe(true);
    expect(shouldRelaySignal("SIGINT", false)).toBe(true);
    expect(shouldRelaySignal("SIGHUP", false)).toBe(true);
    expect(shouldRelaySignal("SIGTERM", false)).toBe(true);
  });

  // A real Ctrl-C typed into a pty reaches the whole foreground process group,
  // the wrapped command included. Relaying it as well delivered a second
  // SIGINT, which tools like terraform read as "exit immediately".
  const hasPython = spawnSync("python3", ["--version"]).status === 0;
  test.skipIf(process.platform === "win32" || !hasPython)(
    "one Ctrl-C on a terminal reaches the wrapped command once",
    () => {
      const cwd = tmp("stack-exec-pty-");
      writeFileSync(join(cwd, ".stack.toml"), '[stack]\nversion = "1"\n');
      const log = join(cwd, "sigint.log");
      const started = join(cwd, "started");
      const wrapped = join(cwd, "wrapped.mjs");
      writeFileSync(
        wrapped,
        `import { appendFileSync, writeFileSync } from "node:fs";
let exitTimer;
process.on("SIGINT", () => {
  appendFileSync(${JSON.stringify(log)}, "INT\\n");
  // Leave a short window after the first SIGINT so any duplicate relayed signal is still logged.
  if (!exitTimer) exitTimer = setTimeout(() => process.exit(7), 300);
});
setTimeout(() => process.exit(8), 15_000);
writeFileSync(${JSON.stringify(started)}, "");
`,
      );
      const driver = `
import os, pty, sys, time
started, argv = sys.argv[1], sys.argv[2:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
for _ in range(400):
    if os.path.exists(started): break
    time.sleep(0.05)
os.write(fd, b"\\x03")
while True:
    try:
        if not os.read(fd, 1024): break
    except OSError: break
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;
      // Relaying races the terminal's own delivery, so repeat to catch it.
      for (let i = 0; i < 4; i++) {
        rmSync(log, { force: true });
        rmSync(started, { force: true });
        const r = spawnSync(
          "python3",
          [
            "-I",
            "-c",
            driver,
            started,
            process.execPath,
            CLI_ENTRY,
            "exec",
            "--",
            process.execPath,
            wrapped,
          ],
          {
            cwd,
            encoding: "utf8",
            env: {
              ...process.env,
              NO_COLOR: "1",
              STACK_NO_UPDATE_CHECK: "1",
              STACK_TELEMETRY: "0",
              STACK_NO_TELEMETRY: "1",
              PATH: `${fakePhantomDir()}${delimiter}${process.env.PATH ?? ""}`,
            },
          },
        );
        expect(existsSync(started)).toBe(true);
        expect(readFileSync(log, "utf8")).toBe("INT\n");
        expect(r.status).toBe(7);
      }
    },
    120_000,
  );
});

describe("execFailureNote", () => {
  test("127 is the shell's command-not-found", () => {
    expect(execFailureNote(["nmp", "test"], 127, null)).toBe(
      "`nmp` was not found (exit 127). Check the spelling, or install it and make sure it is on PATH, then run `stack exec -- nmp test` again.",
    );
  });

  test("126 is found but not executable", () => {
    expect(execFailureNote(["./run.sh"], 126, null)).toBe(
      "`./run.sh` could not be executed (exit 126: not a program, or no execute permission). Run `chmod +x ./run.sh` if it is your script, then retry.",
    );
  });

  test("a signal names the command, not phantom", () => {
    expect(execFailureNote(["node", "server.js"], null, "SIGTERM")).toBe(
      "`node server.js` was killed by SIGTERM.",
    );
  });

  test("a long command is shortened so the line stays readable", () => {
    const note = execFailureNote(["node", "-e", "x".repeat(200)], 1, null);
    expect(note).toBe(`\`node -e ${"x".repeat(49)}...\` exited 1; its output above says why.`);
  });
});
