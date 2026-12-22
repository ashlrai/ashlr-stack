import { type StackConfig, hasConfig, readConfig } from "./config.ts";
import { enclosingProjectRoot } from "./errors.ts";
import { type ServiceReportEntry, serviceReportEntries } from "./list.ts";
import {
  INIT_STEP,
  INSTALL_STEP,
  type NextStep,
  PROVIDERS_STEP,
  enterRootStep,
} from "./next-step.ts";
import { PhantomTimeoutError, listSecrets, probePhantomInstalled } from "./phantom.ts";

/**
 * Run independent `stack status` probes together.
 * A slow probe times out on its own. Results stay in input order.
 */

/** One probe cannot hold the command longer than this. */
export const STATUS_CHECK_TIMEOUT_MS = 2_000;

/** How many probes may run at once. Status only has a few. */
export const STATUS_CHECK_CONCURRENCY = 3;

export class StatusCheckTimeoutError extends Error {
  readonly checkName: string;
  readonly timeoutMs: number;

  constructor(checkName: string, timeoutMs: number) {
    super(`status check ${checkName} timed out after ${timeoutMs}ms`);
    this.name = "StatusCheckTimeoutError";
    this.checkName = checkName;
    this.timeoutMs = timeoutMs;
  }
}

export interface StatusCheck<T> {
  name: string;
  run: () => Promise<T>;
}

export type StatusCheckResult<T> =
  | { name: string; state: "ok"; value: T }
  | { name: string; state: "error"; error: unknown }
  | { name: string; state: "timeout"; error: StatusCheckTimeoutError };

export interface StatusCheckRunOptions {
  timeoutMs: number;
  concurrency: number;
}

/**
 * Run `checks` in batches of `concurrency`. Each batch uses `Promise.allSettled`,
 * so one rejection does not cancel the rest. The returned array matches input order.
 */
export async function runStatusChecks<T>(
  checks: readonly StatusCheck<T>[],
  opts: StatusCheckRunOptions,
): Promise<Array<StatusCheckResult<T>>> {
  const results: Array<StatusCheckResult<T>> = [];
  // NaN would make the loop below stop before the first batch and drop every probe.
  const concurrency = Number.isFinite(opts.concurrency)
    ? Math.max(1, Math.floor(opts.concurrency))
    : 1;
  for (let start = 0; start < checks.length; start += concurrency) {
    const batch = checks.slice(start, start + concurrency);
    const settled = await Promise.allSettled(
      batch.map((check) => withTimeout(check.name, startCheck(check), opts.timeoutMs)),
    );
    for (let i = 0; i < batch.length; i++) {
      const check = batch[i];
      const item = settled[i];
      if (!check || !item) continue;
      results.push(toResult(check.name, item));
    }
  }
  return results;
}

/** A probe that throws before returning a promise is an error result, not a crash. */
function startCheck<T>(check: StatusCheck<T>): Promise<T> {
  try {
    return check.run();
  } catch (error) {
    return Promise.reject(error);
  }
}

function toResult<T>(name: string, item: PromiseSettledResult<T>): StatusCheckResult<T> {
  if (item.status === "fulfilled") return { name, state: "ok", value: item.value };
  if (item.reason instanceof StatusCheckTimeoutError) {
    return { name, state: "timeout", error: item.reason };
  }
  return { name, state: "error", error: item.reason };
}

function withTimeout<T>(name: string, promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new StatusCheckTimeoutError(name, timeoutMs));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Stable machine shape for `stack status --json`. Consumers (Phantom's
 * `ashlr stack status`, onboard, MCP clients) parse `services[].name`, so
 * fields may be added but existing ones must not change meaning.
 * Secret *names* only — never values.
 */
export interface StatusReport {
  schema: "ashlr.stack.status/v1";
  next_step: NextStep;
  config: {
    present: boolean;
    project_id: string | null;
    template: string | null;
  };
  phantom: {
    installed: boolean;
    /** Names in the vault, or null when the vault could not be read. */
    secret_count: number | null;
    /** Present only when secret_count is null because the vault read timed out or failed. */
    secret_count_error?: "timeout" | "error";
    /** Present only when `phantom --version` timed out, so installed is unknown. */
    installed_error?: "timeout";
  };
  services: ServiceReportEntry[];
}

export function buildStatusReport(input: {
  config: StackConfig | undefined;
  /** Parent directory holding a .stack.toml when this one has none. */
  projectRoot?: string;
  phantomInstalled: boolean;
  secretCount: number | null;
  secretCountError?: "timeout" | "error";
  installedError?: "timeout";
}): StatusReport {
  const { config } = input;
  const secretCount = input.phantomInstalled ? input.secretCount : null;
  return {
    schema: "ashlr.stack.status/v1",
    next_step: !config
      ? input.projectRoot
        ? enterRootStep(input.projectRoot)
        : INIT_STEP
      : input.installedError
        ? {
            summary: "Try the status check again; Phantom did not answer.",
            command: "stack status",
          }
        : !input.phantomInstalled
          ? INSTALL_STEP
          : secretCount === null
            ? { summary: "Check access to stored secrets.", command: "phantom list --json" }
            : Object.keys(config.services).length === 0
              ? PROVIDERS_STEP
              : { summary: "Check your services.", command: "stack doctor" },
    config: {
      present: config !== undefined,
      project_id: config?.stack.project_id ?? null,
      template: config?.stack.template ?? null,
    },
    phantom: {
      installed: input.phantomInstalled,
      secret_count: secretCount,
      ...(secretCount === null && input.phantomInstalled && input.secretCountError
        ? { secret_count_error: input.secretCountError }
        : {}),
      ...(input.installedError ? { installed_error: input.installedError } : {}),
    },
    services: serviceReportEntries(config),
  };
}

/** Probes `stack status` can swap in tests. Production uses the real filesystem and Phantom. */
export interface StatusDeps {
  hasConfig: () => boolean;
  readConfig: () => Promise<StackConfig>;
  /** The parent project's root when this directory has no .stack.toml. */
  projectRoot?: () => string | undefined;
  /** `"timeout"` means installed is unknown, not missing. */
  isPhantomInstalled: (timeoutMs: number) => Promise<boolean | "timeout">;
  /** Throws when the vault cannot be read; null also means unreadable. */
  countSecrets: (timeoutMs: number) => Promise<number | null>;
}

/** `cwd` is the project directory; undefined means the process working directory. */
export function defaultStatusDeps(cwd?: string): StatusDeps {
  return {
    hasConfig: () => hasConfig(cwd),
    readConfig: () => readConfig(cwd),
    projectRoot: () => enclosingProjectRoot(cwd ?? process.cwd()),
    isPhantomInstalled: async (timeoutMs) => {
      const state = await probePhantomInstalled({ timeoutMs });
      return state === "timeout" ? "timeout" : state === "installed";
    },
    // The version probe runs as its own check, so the vault list overlaps it.
    // Errors propagate so status can tell a timeout from a failed read.
    countSecrets: async (timeoutMs) =>
      (await listSecrets(cwd, { skipInstallCheck: true, timeoutMs })).length,
  };
}

type ProbeValue =
  | { kind: "phantom"; installed: boolean | "timeout" }
  | { kind: "secrets"; count: number | null };

export interface LoadedStatus {
  hasStack: boolean;
  config: StackConfig | undefined;
  /** Set when there is no .stack.toml here but a parent directory has one. */
  projectRoot?: string;
  phantomInstalled: boolean;
  /** Null when Phantom is missing or the vault could not be read. */
  secretCount: number | null;
  /** Why secretCount is null while Phantom is installed. */
  secretCountError?: "timeout" | "error";
  /** Set when the version probe timed out and the vault list did not prove Phantom is there. */
  installedError?: "timeout";
}

/**
 * Config, Phantom, and the vault count are independent. They run together
 * (three at once at most: config plus two capped probes). The config read has
 * no timeout, as on main, and a config failure still throws the original
 * error. A Phantom or vault failure becomes the same installed/count values
 * the sequential command used, plus a marker saying whether it timed out.
 */
export async function loadStatus(
  deps: StatusDeps = defaultStatusDeps(),
  opts: StatusCheckRunOptions = {
    timeoutMs: STATUS_CHECK_TIMEOUT_MS,
    concurrency: STATUS_CHECK_CONCURRENCY,
  },
): Promise<LoadedStatus> {
  const hasStack = deps.hasConfig();
  const configPromise = hasStack ? deps.readConfig() : Promise.resolve(undefined);
  // Avoid an unhandled rejection while the probes run; the await below rethrows.
  configPromise.catch(() => {});
  const probeOpts = { ...opts, concurrency: Math.max(1, opts.concurrency - 1) };
  const checks: Array<StatusCheck<ProbeValue>> = [
    {
      name: "phantom",
      run: async () => ({
        kind: "phantom",
        installed: await deps.isPhantomInstalled(opts.timeoutMs),
      }),
    },
    {
      name: "secrets",
      run: async () => ({ kind: "secrets", count: await deps.countSecrets(opts.timeoutMs) }),
    },
  ];
  const [probes, config] = await Promise.all([runStatusChecks(checks, probeOpts), configPromise]);
  const [phantomResult, secretsResult] = probes;
  const installState = phantomFrom(phantomResult);
  const secrets = secretsFrom(secretsResult);
  // A vault list that answered proves Phantom is installed even if --version was slow.
  const phantomInstalled =
    installState === true || (installState === "timeout" && secrets.count !== null);
  const loaded: LoadedStatus = {
    hasStack,
    config,
    phantomInstalled,
    secretCount: phantomInstalled ? secrets.count : null,
  };
  const projectRoot = hasStack ? undefined : deps.projectRoot?.();
  if (projectRoot) loaded.projectRoot = projectRoot;
  if (installState === "timeout" && !phantomInstalled) loaded.installedError = "timeout";
  if (phantomInstalled && secrets.count === null && secrets.error) {
    loaded.secretCountError = secrets.error;
  }
  return loaded;
}

/** A thrown install probe matches `isPhantomInstalled` returning false. A timeout stays unknown. */
function phantomFrom(result: StatusCheckResult<ProbeValue> | undefined): boolean | "timeout" {
  if (result?.state === "timeout") return "timeout";
  if (result?.state !== "ok" || result.value.kind !== "phantom") return false;
  return result.value.installed;
}

function isTimeout(err: unknown): boolean {
  return err instanceof StatusCheckTimeoutError || err instanceof PhantomTimeoutError;
}

/** A thrown or timed out count is null, as `countSecrets` returned, with the cause kept. */
function secretsFrom(result: StatusCheckResult<ProbeValue> | undefined): {
  count: number | null;
  error?: "timeout" | "error";
} {
  if (!result) return { count: null, error: "error" };
  if (result.state === "timeout") return { count: null, error: "timeout" };
  if (result.state === "error") {
    return { count: null, error: isTimeout(result.error) ? "timeout" : "error" };
  }
  if (result.value.kind !== "secrets" || result.value.count === null) {
    return { count: null, error: "error" };
  }
  return { count: result.value.count };
}
