import { expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coverageResult, diagnoseCoverage } from "./coverage-diagnostic.ts";

// Nested `bun test --coverage` spawns exceed Bun's 5s default under contention.
setDefaultTimeout(30_000);

test.each([
  [0, null, 80, "passed", 0],
  [1, null, 80, "test-command-failed", 1],
  [1, null, 0, "test-command-failed", 1],
  [0, null, 0, "missing-artifact", 2],
  [null, null, 0, "runner-error", 3],
  [null, "SIGTERM", 80, "runner-error", 3],
] as const)("classifies exit=%s signal=%s bytes=%s", (code, signal, bytes, status, exit) => {
  expect(coverageResult(code, signal, bytes)).toMatchObject({ status, exit_code: exit });
});

test("real Bun runs distinguish failed tests, passing tests and missing artifacts", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "coverage-fixture-"));
  try {
    // An old artifact must never make a source-free run appear covered.
    mkdirSync(join(cwd, "coverage"));
    writeFileSync(join(cwd, "coverage/lcov.info"), "stale");
    writeFileSync(join(cwd, "source.ts"), "export function value() { return 42; }\n");
    const fixture = join(cwd, "fixture.test.ts");
    const sourceTest = (expected: number) =>
      `import {test,expect} from "bun:test"; import {value} from "./source.ts";
test("value", () => expect(value()).toBe(${expected}));`;
    writeFileSync(fixture, sourceTest(42));
    const passed = await diagnoseCoverage(cwd);
    expect(passed.status).toBe("passed");
    expect(passed.artifact_bytes).toBeGreaterThan(0);
    writeFileSync(fixture, sourceTest(0));
    const cli = spawnSync(process.execPath, [join(import.meta.dir, "coverage-diagnostic.ts")], {
      cwd,
      encoding: "utf8",
    });
    const failed = JSON.parse(cli.stdout);
    expect(cli.status).toBe(1);
    expect(failed.status).toBe("test-command-failed");
    expect(failed.test_exit_code).toBe(1);
    expect(failed.artifact_bytes).toBeGreaterThan(0);
    writeFileSync(
      fixture,
      'import {test,expect} from "bun:test"; test("empty",()=>expect(true).toBe(true));',
    );
    expect(await diagnoseCoverage(cwd)).toMatchObject({
      status: "missing-artifact",
      test_exit_code: 0,
      artifact_bytes: 0,
      exit_code: 2,
    });
    expect(readFileSync(join(cwd, "coverage/lcov.info"), "utf8")).toBe("stale");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a missing working directory is a runner error with a null signal", async () => {
  const parent = mkdtempSync(join(tmpdir(), "coverage-missing-"));
  const missing = join(parent, "missing-cwd");
  try {
    const report = await diagnoseCoverage(missing, [], 1_000);
    expect(report).toMatchObject({
      status: "runner-error",
      test_exit_code: null,
      signal: null,
      artifact_bytes: 0,
      exit_code: 3,
    });
    expect(JSON.parse(JSON.stringify(report)).signal).toBeNull();
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("coverage options cannot be overridden by test filters", () => {
  expect(() => diagnoseCoverage(process.cwd(), ["--coverage-dir=coverage"])).toThrow(
    "test paths only",
  );
});

// Bun 1.2.0 ignores spawnSync's timeout and reports a nonzero exit as a
// SystemError. Own the caller deadline so both the floor and current Bun prove
// the report arrives before the stalled module can finish.
function spawnBeforeDeadline(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; deadlineMs: number },
): Promise<{
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: Error;
  timedOut: boolean;
}> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (caught) {
      resolve({
        status: null,
        signal: null,
        stdout: "",
        stderr: "",
        error: caught instanceof Error ? caught : new Error("failed to start"),
        timedOut: false,
      });
      return;
    }
    const stdout: string[] = [];
    const stderr: string[] = [];
    let settled = false;
    let timedOut = false;
    let error: Error | undefined;
    const finish = (status: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        status,
        signal,
        stdout: stdout.join(""),
        stderr: stderr.join(""),
        error,
        timedOut,
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        finish(null, "SIGKILL");
      }
    }, options.deadlineMs);
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout.push(chunk);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr.push(chunk);
    });
    child.once("error", (failure) => {
      error = failure;
      try {
        child.kill("SIGKILL");
      } catch {
        finish(null, null);
      }
    });
    child.once("close", (status, signal) => {
      finish(status, signal);
    });
  });
}

test("a stalled module emits a timeout report before an outer deadline", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "coverage-stalled-"));
  try {
    const scratch = join(cwd, "scratch");
    mkdirSync(scratch);
    // The module outlives the diagnostic deadline. The caller deadline is the
    // difference, so it stays strictly between them while giving nested Bun
    // launches enough startup headroom under load.
    const stallMs = 20_000;
    const diagnosticTimeoutMs = 3_000;
    const outerDeadlineMs = stallMs - diagnosticTimeoutMs;
    expect(outerDeadlineMs).toBeGreaterThan(diagnosticTimeoutMs);
    expect(stallMs).toBeGreaterThan(outerDeadlineMs);
    // Bun's per-test timeout cannot interrupt module loading. Ignore SIGTERM
    // too: the diagnostic must stop the runner before its own caller times out.
    writeFileSync(
      join(cwd, "stalled.test.ts"),
      [
        'import {writeFileSync} from "node:fs";',
        'process.on("SIGTERM", () => {});',
        'writeFileSync("started", "yes");',
        `await new Promise((resolve) => setTimeout(resolve, ${stallMs}));`,
      ].join("\n"),
    );
    const result = await spawnBeforeDeadline(
      process.execPath,
      [join(import.meta.dir, "coverage-diagnostic.ts"), `--timeout-ms=${diagnosticTimeoutMs}`],
      {
        cwd,
        env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch },
        deadlineMs: outerDeadlineMs,
      },
    );
    expect(result.timedOut).toBe(false);
    expect(result.error).toBeUndefined();
    expect(readFileSync(join(cwd, "started"), "utf8")).toBe("yes");
    expect(result.status).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schema: "ashlr.stack.coverage-diagnostic/v1",
      status: "timed-out",
      signal: "SIGKILL",
      exit_code: 3,
    });
    expect(readdirSync(scratch)).toEqual([]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a timeout fails even if the runner wrote coverage or exited during termination", () => {
  expect(coverageResult(0, null, 80, true)).toMatchObject({ status: "timed-out", exit_code: 3 });
});

test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
  "invalid timeout %s cannot disable the deadline",
  (timeout) => {
    expect(() => diagnoseCoverage(process.cwd(), [], timeout)).toThrow("Timeout must be");
  },
);

test.each(["--timeout-ms=0", "--timeout-ms=500=invalid", "--coverage-dir=coverage"])(
  "CLI setup failure for %s still emits JSON",
  (arg) => {
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dir, "coverage-diagnostic.ts"), arg],
      {
        encoding: "utf8",
        timeout: 20_000,
      },
    );
    expect(result.status).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: "runner-error", exit_code: 3 });
  },
);

test("diagnostic stays aligned with the workflow's coverage command and artifact", () => {
  const workflow = readFileSync(join(import.meta.dir, "../.github/workflows/coverage.yml"), "utf8");
  expect(workflow).toContain("bun test --coverage --coverage-reporter=lcov");
  expect(workflow).toContain("set -euo pipefail");
  expect(workflow).toContain("test -s coverage/lcov.info");
});
