/**
 * Retry-with-backoff wrapper for `fetch`. Used by provider healthchecks and
 * read-only API calls; NEVER wire this in on mutating requests (POST / PUT /
 * PATCH / DELETE) unless the caller explicitly opts in via `idempotent: true`
 * — we'd rather surface a failure than risk double-charging a provider API or
 * duplicating an upstream resource.
 *
 * Design notes:
 *   - Pure dependency: `globalThis.fetch` + `setTimeout`. No new runtime deps.
 *   - Honors `Retry-After` (both integer-seconds and HTTP-date formats).
 *   - Exponential backoff with jitter so a flock of retries doesn't stampede.
 *   - Abortable via the passed `AbortSignal` — stops the loop between attempts.
 */

import { StackError, errorMessage } from "./errors.ts";

export interface RetryOptions {
  /** How many retry attempts (after the initial try). Default: 3. */
  retries?: number;
  /** Base delay in ms for the exponential backoff. Default: 400. */
  baseDelayMs?: number;
  /** Cap on a single sleep interval (before jitter). Default: 8000. */
  maxDelayMs?: number;
  /**
   * Predicate deciding whether a non-ok Response should be retried. Default
   * matches the common "transient" set: 429, 500, 502, 503, 504.
   */
  retryOn?: (res: Response) => boolean;
  /**
   * Whether the caller considers the request safe to retry. If omitted, we
   * derive from `init.method`: GET and HEAD are idempotent, everything else
   * is not. Set this explicitly for edge cases (e.g. a PUT to a versioned
   * URL that the caller knows is safe).
   */
  idempotent?: boolean;
  /** Caller-supplied abort signal. Cancels both the active fetch and any pending sleep. */
  signal?: AbortSignal;
}

const DEFAULT_RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

function defaultRetryOn(res: Response): boolean {
  return DEFAULT_RETRY_STATUSES.has(res.status);
}

/**
 * Drop-in replacement for `fetch` that retries idempotent requests on
 * transient failures. Returns the final `Response` — callers still check
 * `.ok` themselves. Non-idempotent methods (POST/PUT/PATCH/DELETE) are
 * executed exactly once unless `idempotent: true` is passed.
 */
export async function fetchWithRetry(
  input: string | URL | Request,
  init?: RequestInit,
  opts: RetryOptions = {},
): Promise<Response> {
  const retries = opts.retries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 400;
  const maxDelayMs = opts.maxDelayMs ?? 8000;
  const retryOn = opts.retryOn ?? defaultRetryOn;
  const idempotent =
    opts.idempotent ??
    isIdempotent(init?.method ?? (input instanceof Request ? input.method : undefined));
  const requestSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const mergedInit = mergeSignal({ ...init, signal: requestSignal }, opts.signal);
  const signal = mergedInit.signal ?? undefined;

  let attempt = 0;
  while (true) {
    if (signal?.aborted) throw abortError(signal);

    try {
      const res = await fetch(input, mergedInit);
      if (res.ok || !idempotent || !retryOn(res)) return res;

      if (attempt >= retries) return res;

      const waitMs = computeDelay(res, attempt, baseDelayMs, maxDelayMs);
      await sleep(waitMs, signal);
      attempt++;
    } catch (err) {
      // Network-level failure (DNS, connection reset, fetch threw). Only retry
      // for idempotent requests — a POST that "failed" may have actually been
      // accepted by the remote before the connection dropped.
      if (signal?.aborted) throw abortError(signal);
      if (isAbortError(err)) throw err;
      if (!idempotent || attempt >= retries) throw networkError(input, err, idempotent);
      const waitMs = computeDelay(undefined, attempt, baseDelayMs, maxDelayMs);
      await sleep(waitMs, signal);
      attempt++;
    }
  }
}

/**
 * The provider's own one-line explanation from a failed response, for an
 * error message: the `message` / `error` / `detail` field of a JSON body, or
 * the first line of a plain-text one. Bounded to 200 characters and never the
 * whole body, which can be an HTML error page or echo the request back.
 */
export async function responseReason(res: Response): Promise<string | undefined> {
  let text: string;
  try {
    text = (await res.text()).trim();
  } catch {
    return undefined;
  }
  if (!text || text.startsWith("<")) return undefined;
  let reason: unknown = text.split("\n")[0];
  try {
    const body = JSON.parse(text) as Record<string, unknown> | null;
    const nested = body?.error as Record<string, unknown> | string | undefined;
    reason =
      body?.message ??
      (typeof nested === "string" ? nested : nested?.message) ??
      body?.error_description ??
      body?.detail;
  } catch {
    /* plain text: keep the first line */
  }
  if (typeof reason !== "string") return undefined;
  const line = reason.replace(/\s+/g, " ").trim().replace(/\.$/, "");
  if (!line) return undefined;
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/**
 * A connection-level failure, rewritten to name the host. Bun's own message
 * ("Unable to connect. Is the computer able to access the url?") names
 * neither the host nor what to do. Only the host is shown: a URL can carry
 * query parameters, and the original error stays on `cause` for --debug.
 */
function networkError(input: string | URL | Request, err: unknown, idempotent: boolean): unknown {
  if (err instanceof StackError) return err;
  let host = "the provider API";
  try {
    host = new URL(input instanceof Request ? input.url : input).host;
  } catch {
    /* keep the generic name */
  }
  const reason = errorMessage(err);
  const sent = idempotent
    ? ""
    : " The request may have reached it before the connection failed, so check the provider dashboard for a new resource before retrying.";
  return new StackError("NETWORK_UNREACHABLE", `Could not reach ${host} (${reason}).${sent}`, {
    cause: err,
  });
}

function isIdempotent(method?: string): boolean {
  if (!method) return true; // fetch defaults to GET
  const upper = method.toUpperCase();
  return upper === "GET" || upper === "HEAD";
}

/**
 * Exponential backoff with jitter, overridden by a server-supplied
 * `Retry-After` if present. Jitter prevents thundering-herd when a burst of
 * callers all see the same 429 and pick the same deterministic delay.
 */
function computeDelay(
  res: Response | undefined,
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
): number {
  if (res) {
    const header = res.headers.get("retry-after");
    const parsed = parseRetryAfter(header);
    if (parsed !== undefined) return Math.max(0, Math.min(parsed, maxDelayMs * 4));
  }
  const exp = Math.min(baseDelayMs * 2 ** attempt, maxDelayMs);
  const jitter = Math.random() * baseDelayMs;
  return exp + jitter;
}

/**
 * Parse a Retry-After header. The spec allows either a non-negative integer
 * (seconds) or an HTTP-date (RFC 7231). Returns ms, or undefined if we can't
 * parse it — callers then fall back to exponential backoff.
 */
export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (trimmed === "") return undefined;

  // Integer-seconds form.
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  }

  // HTTP-date form. Date.parse understands RFC 7231 formats; if it fails it
  // returns NaN and we fall through.
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    const delta = asDate - Date.now();
    return delta > 0 ? delta : 0;
  }

  return undefined;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Merge a caller-supplied `AbortSignal` into the `init.signal` passed to
 * `fetch`. If both are set, either aborting should cancel the request. Using
 * `AbortSignal.any` where available; falling back to a manual linkage on older
 * runtimes.
 */
function mergeSignal(init: RequestInit, external?: AbortSignal): RequestInit {
  if (!external) return init;
  const existing = init.signal;
  if (!existing) return { ...init, signal: external };
  const anyFn = AbortSignal.any;
  if (typeof anyFn === "function") {
    return { ...init, signal: anyFn([existing, external]) };
  }
  // Manual linkage fallback.
  const controller = new AbortController();
  const onAbort = (signal: AbortSignal) => () => controller.abort(signal.reason);
  existing.addEventListener("abort", onAbort(existing), { once: true });
  external.addEventListener("abort", onAbort(external), { once: true });
  if (existing.aborted) controller.abort(existing.reason);
  if (external.aborted) controller.abort(external.reason);
  return { ...init, signal: controller.signal };
}

function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === "string" ? reason : "The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}
