import { type ChildProcess, spawn } from "node:child_process";
import { PhantomNotInstalledError, StackError, isEnoent, phantomInstallFix } from "./errors.ts";
import {
  nativeCwd,
  phantomEnv,
  phantomSpawnTarget,
  resolvePhantomBinary,
  windowsScriptLaunch,
} from "./phantom-process.ts";

/**
 * Thin wrapper around the `phantom` CLI. Stack never stores secrets locally —
 * every read/write goes through Phantom. If Phantom is missing, we surface a
 * clear install hint instead of silently falling back to a weaker store.
 */

export interface PhantomExecResult {
  stdout: string;
  stderr: string;
  code: number;
  signal?: NodeJS.Signals;
  completion?: "exited" | "signal" | "unknown";
  /** True when `timeoutMs` elapsed and Stack killed the child. */
  timedOut?: boolean;
}

/**
 * A phantom call was killed after its `timeoutMs`. Distinct from a failed or
 * unparseable call. The fix names the verb that hung so it can be run by hand.
 */
export class PhantomTimeoutError extends StackError {
  constructor(args: string[], timeoutMs: number | undefined) {
    const verb = args[0] ?? "";
    const elapsed =
      typeof timeoutMs === "number" && Number.isFinite(timeoutMs) ? ` after ${timeoutMs}ms` : "";
    super(
      "PHANTOM_TIMEOUT",
      `phantom ${verb} timed out${elapsed}. Run \`phantom ${verb}\` yourself to see where it hangs. If it hangs there too: ${phantomInstallFix("upgrade")}, then retry.`,
      { hint: false },
    );
    this.name = "PhantomTimeoutError";
  }
}

/** Interpret close fields only; this does not attest provider or vault state. */
export function completionForClose(
  code: number | null,
  signal: NodeJS.Signals | null,
): NonNullable<PhantomExecResult["completion"]> {
  return signal ? "signal" : code === null ? "unknown" : "exited";
}

/**
 * Node on Windows reports a killed child as an exit status, not a signal.
 * 130, 137, and 143 are the bash conventions for SIGINT, SIGKILL, and SIGTERM.
 */
export function windowsExitSignal(code: number | null): NodeJS.Signals | null {
  if (process.platform !== "win32" || code === null) return null;
  if (code === 130) return "SIGINT";
  if (code === 137) return "SIGKILL";
  if (code === 143) return "SIGTERM";
  return null;
}

let cachedInstalled: boolean | undefined;

/** Real launches dispatch shebangs. A test spawn stub sees the phantom argv unchanged. */
function spawnPhantom(
  file: string,
  args: readonly string[],
  options: Parameters<typeof spawn>[2],
): ReturnType<typeof spawn> {
  const launch = windowsScriptLaunch(file, args);
  if (!launch) return spawn(file, args, options);
  return spawn(launch.file, launch.args, {
    ...options,
    ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true as const } : {}),
  });
}

let spawnImpl: typeof spawn = spawnPhantom as typeof spawn;

/** Tests only. The parent ends the child it spawned. Call with no argument to clear. */
let phantomKillArm: ((child: ChildProcess, args: readonly string[]) => void) | undefined;
export function __armPhantomKill(
  arm?: (child: ChildProcess, args: readonly string[]) => void,
): void {
  phantomKillArm = arm;
}

/**
 * `phantom --version` as three states. A timeout is not cached, because a slow
 * Phantom is still installed; the next probe asks again.
 */
export async function probePhantomInstalled(opts?: {
  timeoutMs?: number;
}): Promise<"installed" | "missing" | "timeout"> {
  if (cachedInstalled !== undefined) return cachedInstalled ? "installed" : "missing";
  try {
    const result = await exec(
      ["--version"],
      opts?.timeoutMs !== undefined
        ? { allowFailure: true, timeoutMs: opts.timeoutMs }
        : { allowFailure: true },
    );
    if (result.timedOut) return "timeout";
    cachedInstalled = result.code === 0 && result.completion === "exited";
  } catch {
    cachedInstalled = false;
  }
  return cachedInstalled ? "installed" : "missing";
}

export async function isPhantomInstalled(opts?: { timeoutMs?: number }): Promise<boolean> {
  return (await probePhantomInstalled(opts)) === "installed";
}

export async function assertPhantomInstalled(): Promise<void> {
  if (!(await isPhantomInstalled())) throw new PhantomNotInstalledError();
}

export interface ExecOptions {
  cwd?: string;
  allowFailure?: boolean;
  stdin?: string;
  /** If true, inherit stdio so interactive flows (OAuth browser) work. */
  interactive?: boolean;
  /** Kill the phantom child after this many milliseconds. */
  timeoutMs?: number;
}

export async function exec(args: string[], opts: ExecOptions = {}): Promise<PhantomExecResult> {
  // Filter the inherited environment and resolve against the caller's PATH
  // before applying the project cwd; see phantom-process.ts.
  const env = phantomEnv(process.env);
  const binary = resolvePhantomBinary(env);
  return new Promise((resolvePromise, reject) => {
    const hasTimeout = typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs);
    // A timed probe gets its own process group (POSIX) so a timeout can kill
    // phantom and any grandchild holding its stdio. Interactive runs stay in
    // the foreground group so the TTY keeps working.
    const useGroup = hasTimeout && !opts.interactive && process.platform !== "win32";
    const target = phantomSpawnTarget(binary, args);
    const cwd = opts.cwd === undefined ? undefined : nativeCwd(opts.cwd);
    const child = spawnImpl(target.file, target.args, {
      env,
      cwd,
      stdio: opts.interactive ? "inherit" : ["pipe", "pipe", "pipe"],
      // npm and bun global installs on Windows are phantom.cmd. CreateProcess
      // cannot start those shims. Quote them through cmd.exe /e:ON /v:OFF /d /c.
      // An exe is spawned with no shell.
      windowsHide: true,
      ...(target.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      ...(useGroup ? { detached: true } : {}),
    });
    let sentKill: NodeJS.Signals | null = null;
    const kill = child.kill.bind(child) as ChildProcess["kill"];
    child.kill = ((signal?: NodeJS.Signals | number) => {
      sentKill = typeof signal === "string" ? signal : "SIGTERM";
      return kill(signal);
    }) as ChildProcess["kill"];
    phantomKillArm?.(child, args);

    let stdout = "";
    let stderr = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let settled = false;
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const killTree = () => {
      if (useGroup && child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
          return;
        } catch {
          // Group already gone or not a group leader; fall back to the child.
        }
      }
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    };
    const releaseChild = () => {
      // A grandchild may still hold the pipes; never let them (or the child)
      // keep the CLI's event loop alive after we have settled.
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
    };
    const settle = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimer();
      if (timedOut) releaseChild();
      // A signal/unknown exit is not evidence that a vault mutation committed.
      const result: PhantomExecResult = {
        stdout,
        stderr,
        code: signal ? code || 1 : (code ?? 1),
        completion: completionForClose(code, signal),
        ...(signal ? { signal } : {}),
        ...(timedOut ? { timedOut: true } : {}),
      };
      if (result.code !== 0 && !opts.allowFailure) {
        // Interactive runs inherit stdio, so there is no captured detail: end
        // the sentence instead of leaving "failed (exit 3): " before the hint.
        const detail = stderr.trim() || stdout.trim();
        reject(
          new StackError(
            "PHANTOM_EXEC_FAILED",
            result.completion === "exited"
              ? `phantom ${formatArgsForError(args)} failed (exit ${result.code})${detail ? `: ${detail}` : "."}`
              : `phantom ${formatArgsForError(args)} did not complete (${result.completion}); result unconfirmed`,
          ),
        );
        return;
      }
      resolvePromise(result);
    };
    if (hasTimeout) {
      timer = setTimeout(() => {
        timer = undefined;
        timedOut = true;
        killTree();
        // Settle now: do not wait for `close`, which a grandchild can delay.
        settle(null, "SIGKILL");
      }, opts.timeoutMs);
    }

    if (!opts.interactive) {
      child.stdout?.on("data", (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr?.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      if (opts.stdin !== undefined) {
        // Phantom may refuse (e.g. an existing name) and exit before reading
        // stdin; the exit code reports that, so a broken pipe is not fatal.
        child.stdin?.on("error", () => {});
        child.stdin?.write(opts.stdin);
        child.stdin?.end();
      }
    }

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimer();
      if (isEnoent(err)) {
        reject(new PhantomNotInstalledError());
        return;
      }
      reject(err);
    });

    // `close` waits for stdio to drain, so normal runs keep full output.
    // A timed out run has already settled from the timer.
    child.on("close", (code, signal) => {
      // Node reports a killed Git bash child as status 143, not SIGTERM.
      // A native phantom.exe that exits 143 keeps that numeric status.
      const bashLauncher = /(?:^|[\\/])bash(?:\.exe)?$/i.test(target.file);
      const fromBash = bashLauncher ? windowsExitSignal(code) : null;
      const mapped = signal ?? fromBash ?? (sentKill !== null && code !== 0 ? sentKill : null);
      settle(mapped !== null && signal === null ? null : code, mapped);
    });
  });
}

/**
 * Store a NEW secret. The value goes over stdin (`phantom add KEY --stdin`):
 * Phantom Secrets >= 0.7.3 rejects a positional value because argv is visible
 * to process inspection. Phantom never replaces an existing name, so a
 * every completed collision surfaces as `PHANTOM_SECRET_EXISTS`. Historical
 * input equality is never evidence that the current vault still has that value.
 */
export async function addSecret(key: string, value: string, cwd?: string): Promise<void> {
  // Phantom 0.7.9 reads one stdin line and strips CR/LF. Refuse values it
  // cannot preserve before any subprocess, rather than silently truncating.
  if (/[\r\n]/.test(value)) {
    throw new StackError(
      "PHANTOM_SECRET_VALUE_UNSUPPORTED",
      "Phantom Secrets accepts one line per secret; CR/LF values cannot be stored unchanged.",
    );
  }
  await assertPhantomInstalled();
  const result = await exec(["add", key, "--stdin"], { cwd, stdin: value, allowFailure: true });
  // Collision wording from an interrupted child cannot attest a completed
  // create-only refusal.
  if (result.completion !== "exited") {
    throw new StackError(
      "PHANTOM_EXEC_FAILED",
      "Phantom add did not complete; secret storage is unconfirmed.",
    );
  }
  if (result.code === 0) {
    return;
  }
  const detail = result.stderr.trim() || result.stdout.trim();
  if (/already protected|already exists/i.test(detail)) {
    throw new StackError(
      "PHANTOM_SECRET_EXISTS",
      `${key} is already stored in Phantom, and Phantom never replaces a stored secret. Run \`phantom remove ${key}\` in your terminal, then retry.`,
    );
  }
  throw new StackError(
    "PHANTOM_EXEC_FAILED",
    `phantom add ${key} --stdin failed (exit ${result.code})${detail ? `: ${detail}` : "."}`,
  );
}

/**
 * Remove a secret. Phantom Secrets requires a typed confirmation in an
 * attached terminal for `remove`, so headless callers (rollback, CI, agents)
 * cannot remove anything. Pass `interactive: true` only from a human-driven
 * CLI command with a TTY; Phantom then runs its own confirmation prompt.
 * Returns true only when Phantom reports the secret removed.
 */
export async function removeSecret(
  key: string,
  cwd?: string,
  opts: { interactive?: boolean } = {},
): Promise<boolean> {
  await assertPhantomInstalled();
  const result = await exec(["remove", key], {
    cwd,
    allowFailure: true,
    interactive: opts.interactive === true,
  });
  const removed = result.code === 0 && result.completion === "exited";
  return removed;
}

/**
 * Secret names in the vault, from `phantom list --json` (never values). The
 * human `phantom list` output is a decorated table and is not parsed.
 *
 * Throws `PhantomNotInstalledError` exactly when `assertPhantomInstalled`
 * would, but checks it only when the list fails. A parsed `list --json`
 * already proves a working Phantom, so the usual read is one spawn instead of
 * `phantom --version` followed by `phantom list` (about 10 ms per command on
 * macOS), and it marks Phantom installed for later calls in the process.
 */
export async function listSecrets(
  cwd?: string,
  opts?: { timeoutMs?: number; skipInstallCheck?: boolean },
): Promise<string[]> {
  if (opts?.skipInstallCheck || cachedInstalled === true) return readSecretNames(cwd, opts);
  if (cachedInstalled === false) throw new PhantomNotInstalledError();
  let names: string[];
  try {
    names = await readSecretNames(cwd, opts);
  } catch (err) {
    // A missing or broken Phantom also fails `list`: report it as not
    // installed, as the up-front probe did, rather than as an unreadable vault.
    await assertPhantomInstalled();
    throw err;
  }
  cachedInstalled = true;
  return names;
}

/**
 * Starts `listSecrets` for a caller that reports a missing Phantom before
 * anything else (such as a config error). `installed` settles when the list
 * does and is false only for `PhantomNotInstalledError`; `names` rejects
 * with the list's own error when it is awaited.
 */
export function readVault(cwd?: string): { installed: Promise<boolean>; names: Promise<string[]> } {
  const names = listSecrets(cwd);
  names.catch(() => {}); // handled where `names` is awaited
  const installed = names.then(
    () => true,
    (err) => !(err instanceof PhantomNotInstalledError),
  );
  return { installed, names };
}

async function readSecretNames(cwd?: string, opts?: { timeoutMs?: number }): Promise<string[]> {
  const { stdout, code, timedOut } = await exec(["list", "--json"], {
    cwd,
    allowFailure: true,
    ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
  });
  if (timedOut) throw new PhantomTimeoutError(["list"], opts?.timeoutMs);
  if (code !== 0) {
    throw new StackError(
      "PHANTOM_METADATA_UNAVAILABLE",
      "Phantom secret inventory is unavailable; stored names are unknown.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new StackError(
      "PHANTOM_OUTPUT_UNRECOGNIZED",
      "phantom list --json did not return JSON, so Stack cannot see which secrets are stored.",
    );
  }
  if (!Array.isArray(parsed)) {
    throw new StackError(
      "PHANTOM_OUTPUT_UNRECOGNIZED",
      "phantom list --json did not return an array.",
    );
  }
  const names: string[] = [];
  for (const entry of parsed) {
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      !("name" in entry) ||
      typeof entry.name !== "string" ||
      entry.name.length === 0
    ) {
      throw new StackError(
        "PHANTOM_OUTPUT_UNRECOGNIZED",
        "phantom list --json contains unrecognized secret-name metadata.",
      );
    }
    names.push(entry.name);
  }
  return names;
}

/** Configuration observation only: no vault access, initialization or grants. */
export async function assertProjectInitialized(cwd?: string): Promise<void> {
  await assertPhantomInstalled();
  const result = await exec(["status", "--json"], { cwd, allowFailure: true });
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = undefined;
  }
  if (
    result.code !== 0 ||
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !("schema_version" in parsed) ||
    parsed.schema_version !== 1 ||
    !("inspection" in parsed) ||
    parsed.inspection !== "metadata-only" ||
    !("initialized" in parsed) ||
    typeof parsed.initialized !== "boolean"
  ) {
    throw new StackError(
      "PHANTOM_METADATA_UNAVAILABLE",
      "Stack could not tell whether this project's Phantom vault is set up: `phantom status --json` failed or answered in a format Stack does not know.",
    );
  }
  if (!parsed.initialized) {
    throw new StackError(
      "PHANTOM_PROJECT_NOT_INITIALIZED",
      "This project has no Phantom vault yet (`phantom status --json` reports it uninitialized), so there is nowhere to store secrets.",
    );
  }
}

/**
 * Read a secret value. Phantom Secrets >= 0.7.3 only reveals into an attached
 * terminal after a typed confirmation, so from Stack (piped stdio) this fails
 * with `PHANTOM_TRUSTED_TERMINAL_REQUIRED`. Callers must treat a stored value
 * as unreadable and fall back to prompting.
 */
export async function revealSecret(key: string, cwd?: string): Promise<string> {
  await assertPhantomInstalled();
  const result = await exec(["reveal", key], { cwd, allowFailure: true });
  if (result.code === 0) return result.stdout.trim();
  const detail = result.stderr.trim();
  if (/terminal/i.test(detail)) {
    throw new StackError(
      "PHANTOM_TRUSTED_TERMINAL_REQUIRED",
      `Phantom only reveals ${key} in an attached terminal after typed confirmation; Stack cannot read it. Run \`phantom reveal ${key}\` yourself in a terminal, or \`stack login <provider>\` to enter a fresh credential.`,
      { hint: false },
    );
  }
  throw new StackError(
    "PHANTOM_EXEC_FAILED",
    `phantom reveal ${key} failed (exit ${result.code})${detail ? `: ${detail}` : "."}`,
  );
}

export async function syncToPlatform(
  platform: "vercel" | "railway" | "fly",
  projectId: string,
  cwd?: string,
): Promise<void> {
  await assertPhantomInstalled();
  await exec(["sync", "--platform", platform, "--project", projectId], { cwd, interactive: true });
}

/**
 * For tests only. Resets the installation-detection cache so a fake `phantom`
 * binary placed on PATH by a test harness can be picked up.
 */
export function __resetPhantomCache(): void {
  cachedInstalled = undefined;
}

/**
 * For tests only. Replaces the process spawner so a test can stub `phantom`
 * without a real subprocess; call with no argument to restore the real one.
 */
export function __setPhantomSpawn(impl?: typeof spawn): void {
  spawnImpl = impl ?? (spawnPhantom as typeof spawn);
}

/**
 * Redact the secret value in phantom CLI arg lists before they're interpolated
 * into any error message or log line. `phantom add <KEY> <VALUE>` is the main
 * risk surface: without this, a non-zero exit would leak the raw secret in the
 * thrown error. Also redacts `add-secret` just in case a future MCP sub-tool
 * shells out with a different verb.
 */
function formatArgsForError(args: string[]): string {
  const SENSITIVE_FOLLOWERS = new Set(["add", "add-secret"]);
  const redacted = args.map((arg, i) => {
    const prev = args[i - 1];
    // For `add KEY VALUE`, the third arg (i=2 if args[0] is the verb) is the value.
    if (SENSITIVE_FOLLOWERS.has(args[0]) && i === 2) return "<redacted>";
    // `reveal KEY` has no secret value in args, but belt-and-suspenders for future verbs.
    if (prev && SENSITIVE_FOLLOWERS.has(prev) && i === 2) return "<redacted>";
    return arg;
  });
  return redacted.join(" ");
}
