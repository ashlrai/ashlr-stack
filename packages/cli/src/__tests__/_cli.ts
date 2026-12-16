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

export interface RunCliOptions {
  /** Kill the child after this many milliseconds. Default: no limit. */
  timeout?: number;
  /** `code` when the child has no exit status. Default 0, as the per-file copies had. */
  fallbackCode?: number;
}

/**
 * Run `stack <args>` with the running Bun. `NO_COLOR=1` and `CI=1` are set
 * (CI picks the bracketed usage-error format and skips the update check);
 * `env` is merged last, so a caller can override either.
 */
export function runCli(
  args: string[],
  cwd?: string,
  env: Record<string, string> = {},
  options: RunCliOptions = {},
): CliResult {
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    encoding: "utf8",
    cwd,
    env: { ...process.env, NO_COLOR: "1", CI: "1", ...env },
    timeout: options.timeout,
  });
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    code: result.status ?? options.fallbackCode ?? 0,
  };
}

export interface TmpDirs {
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
