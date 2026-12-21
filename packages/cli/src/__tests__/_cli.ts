/**
 * Shared pieces for tests that spawn the CLI from source: the entry path, a
 * runner and per-test temp directories. Test files used to carry their own
 * copy of each.
 */

import { afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** `packages/cli/src/index.ts`, the entry a spawned `stack` runs. */
export const CLI_ENTRY = join(import.meta.dir, "..", "index.ts");

export interface CliResult {
  stdout: string;
  stderr: string;
  /** Exit status; `fallbackCode` when the child was killed by a signal or timeout. */
  code: number;
}

interface RunCliOptions {
  /** Kill the child after this many milliseconds. Default: no limit. */
  timeout?: number;
  /** `code` when the child has no exit status. Default 0, as the per-file copies had. */
  fallbackCode?: number;
  /**
   * `false` hands the child exactly `env`: no `process.env` and no
   * `NO_COLOR`/`CI` defaults, for tests that pin a sealed HOME and PATH or
   * assert the non-CI usage format. Default `true`.
   */
  inheritEnv?: boolean;
}

/**
 * Run `stack <args>` with the running Bun. `NO_COLOR=1` and `CI=1` are set
 * (CI picks the bracketed usage-error format and skips the update check);
 * `env` is merged last, so a caller can override either. The child runs the
 * absolute `CLI_ENTRY`, so the test's cwd does not matter.
 */
const SPAWN_SYNC_IGNORES_TIMEOUT =
  typeof Bun !== "undefined" && Bun.semver.satisfies(Bun.version, "<1.2.5");

const TIMEOUT_WATCHDOG = `(async () => {
const cmd = JSON.parse(process.env._STACK_TEST_CMD ?? "[]");
const ms = Number(process.env._STACK_TEST_TIMEOUT_MS ?? "0");
const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
let timedOut = false;
const timer = setTimeout(() => { timedOut = true; p.kill("SIGKILL"); }, ms);
const [out, err, code] = await Promise.all([
  new Response(p.stdout).text(),
  new Response(p.stderr).text(),
  p.exited,
]);
clearTimeout(timer);
if (out) process.stdout.write(out);
if (err) process.stderr.write(err);
if (timedOut) process.kill(process.pid, "SIGKILL");
process.exit(code);
})();`;

export function runCli(
  args: string[],
  cwd?: string,
  env: Record<string, string | undefined> = {},
  options: RunCliOptions = {},
): CliResult {
  const childEnv =
    options.inheritEnv === false ? { ...env } : { ...process.env, NO_COLOR: "1", CI: "1", ...env };
  const result =
    options.timeout !== undefined && SPAWN_SYNC_IGNORES_TIMEOUT
      ? spawnSync(process.execPath, ["-e", TIMEOUT_WATCHDOG], {
          encoding: "utf8",
          cwd,
          env: {
            ...childEnv,
            _STACK_TEST_CMD: JSON.stringify([process.execPath, CLI_ENTRY, ...args]),
            _STACK_TEST_TIMEOUT_MS: String(options.timeout),
          },
        })
      : spawnSync(process.execPath, [CLI_ENTRY, ...args], {
          encoding: "utf8",
          cwd,
          env: childEnv,
          timeout: options.timeout,
        });
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    code: result.status ?? options.fallbackCode ?? 0,
  };
}

interface TmpDirs {
  /** Create a temp directory named `<prefix>XXXXXX`, removed after the current test. */
  (prefix: string): string;
  /** Remove an existing directory after the current test. Returns `dir`. */
  track(dir: string): string;
}

/**
 * Call once at the top level of a test file (or inside a `describe`): it
 * registers the `afterEach` that removes every directory the returned
 * function created or tracked.
 */
export function tmpDirs(): TmpDirs {
  const created: string[] = [];
  afterEach(() => {
    for (const dir of created.splice(0).reverse()) rmSync(dir, { recursive: true, force: true });
  });
  const track = (dir: string): string => {
    created.push(dir);
    return dir;
  };
  return Object.assign((prefix: string) => track(mkdtempSync(join(tmpdir(), prefix))), { track });
}
