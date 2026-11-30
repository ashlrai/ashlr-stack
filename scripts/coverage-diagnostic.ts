import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEFAULT_TIMEOUT_MS = 600_000;

export interface CoverageDiagnostic {
  schema: "ashlr.stack.coverage-diagnostic/v1";
  status: "passed" | "test-command-failed" | "missing-artifact" | "runner-error" | "timed-out";
  test_exit_code: number | null;
  signal: string | null;
  artifact_bytes: number;
  exit_code: 0 | 1 | 2 | 3;
}

export function coverageResult(
  testExitCode: number | null,
  signal: string | null,
  artifactBytes: number,
  timedOut = false,
): CoverageDiagnostic {
  const status = timedOut
    ? "timed-out"
    : testExitCode === null || signal !== null
      ? "runner-error"
      : testExitCode !== 0
        ? "test-command-failed"
        : artifactBytes === 0
          ? "missing-artifact"
          : "passed";
  return {
    schema: "ashlr.stack.coverage-diagnostic/v1",
    status,
    test_exit_code: testExitCode,
    signal,
    artifact_bytes: artifactBytes,
    exit_code:
      status === "passed"
        ? 0
        : status === "test-command-failed"
          ? 1
          : status === "missing-artifact"
            ? 2
            : 3,
  };
}

/** Reproduce Coverage's Bun command; isolate HOME and artifacts, stream test output to stderr. */
export function diagnoseCoverage(
  cwd: string,
  testFiles: string[] = [],
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<CoverageDiagnostic> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    throw new Error("Timeout must be a positive integer no greater than 2147483647 milliseconds.");
  }
  if (testFiles.some((path) => path.startsWith("-"))) {
    throw new Error("Pass test paths only; coverage options are fixed to match CI.");
  }
  return runDiagnose(cwd, testFiles, timeoutMs);
}

function artifactBytes(coverageDir: string): number {
  const artifact = statSync(join(coverageDir, "lcov.info"), { throwIfNoEntry: false });
  return artifact?.isFile() ? artifact.size : 0;
}

function stop(child: ChildProcess): void {
  try {
    child.kill("SIGKILL");
  } catch {
    // The runner has already exited.
  }
}

/**
 * Bun 1.2.0 ignores `timeout` and `killSignal` on `spawnSync`, so a stalled
 * module runs until it finishes. A nonzero exit is also reported as a
 * SystemError whose `code` is the exit status, not `ETIMEDOUT`. Own the
 * deadline and stop the runner with SIGKILL. The stall fixture ignores
 * SIGTERM, so the default signal would not interrupt it.
 */
function runDiagnose(
  cwd: string,
  testFiles: string[],
  timeoutMs: number,
): Promise<CoverageDiagnostic> {
  const scratch = mkdtempSync(join(tmpdir(), "stack-coverage-"));
  const home = join(scratch, "home");
  const coverage = join(scratch, "coverage");
  try {
    mkdirSync(home);
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true });
    throw error;
  }
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(
        process.execPath,
        [
          "test",
          "--coverage",
          "--coverage-reporter=lcov",
          "--coverage-dir",
          coverage,
          ...testFiles,
        ],
        {
          cwd,
          env: { ...process.env, HOME: home },
          // Keep stdout free for the JSON report. Both runner streams go to stderr.
          stdio: ["ignore", 2, 2],
        },
      );
    } catch {
      resolve(coverageResult(null, null, artifactBytes(coverage), false));
      return;
    }
    let settled = false;
    let timedOut = false;
    let failedToStart = false;
    const finish = (
      status: number | null,
      signal: NodeJS.Signals | null,
      deadlineHit = timedOut,
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let bytes = 0;
      try {
        bytes = artifactBytes(coverage);
      } catch (error) {
        reject(error);
        return;
      }
      resolve(coverageResult(status, signal, bytes, deadlineHit));
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop(child);
    }, timeoutMs);
    // Bun 1.4.5 emits error and then close(errno) with no signal when the
    // working directory is missing. That undefined signal is dropped by JSON.
    child.once("error", () => {
      failedToStart = true;
      stop(child);
    });
    child.once("close", (status, signal) => {
      if (failedToStart) {
        finish(null, null, false);
        return;
      }
      finish(status, signal ?? null);
    });
  }).finally(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
}

async function main(): Promise<void> {
  let report: CoverageDiagnostic;
  try {
    const args = process.argv.slice(2);
    const prefix = "--timeout-ms=";
    const timeout = args[0]?.startsWith(prefix)
      ? Number(args.shift()?.slice(prefix.length))
      : DEFAULT_TIMEOUT_MS;
    report = await diagnoseCoverage(process.cwd(), args, timeout);
  } catch {
    console.error(
      "Coverage diagnostic could not run. Check test paths, timeout and directory access.",
    );
    report = coverageResult(null, null, 0);
  }
  console.log(JSON.stringify(report));
  process.exitCode = report.exit_code;
}

if (import.meta.main) {
  void main();
}
