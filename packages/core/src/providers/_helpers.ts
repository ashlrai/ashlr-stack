import { AsyncLocalStorage } from "node:async_hooks";
import { StackError, apiError, httpStatusFix } from "../errors.ts";
import { type RetryOptions, fetchWithRetry } from "../http.ts";
import { revealSecret } from "../phantom.ts";
import type { AuthHandle, HealthStatus, ProviderContext } from "./_base.ts";
import {
  acceptVerifiedExisting,
  readProviderSecret,
  storeProviderSecret,
} from "./_credential-stage.ts";

/**
 * Shared helpers for every hand-written provider. Before this existed, each
 * provider shipped a byte-for-byte copy of `readLine` and `tryRevealSecret` —
 * one source of truth keeps behaviour consistent.
 */

/**
 * Names whose stored value Phantom refused to reveal to this process (it only
 * reveals into an attached terminal). Lets `stack doctor` tell "stored but
 * unreadable here" apart from "missing", since `tryRevealSecret` returns
 * `undefined` for both. Names only, never values.
 */
const revealRefusals = new AsyncLocalStorage<Set<string>>();

/**
 * Run `fn` and return its result with the names Phantom refused to reveal to
 * it. The set is scoped to the call (and its async continuations), so
 * concurrent callers, such as `stack doctor` checking services in parallel,
 * never see each other's refusals.
 */
export async function collectRevealRefusals<T>(
  fn: () => Promise<T>,
): Promise<{ value: T; refused: string[] }> {
  const refused = new Set<string>();
  const value = await revealRefusals.run(refused, fn);
  return { value, refused: [...refused] };
}

export async function tryRevealSecret(
  key: string,
  ctx?: ProviderContext,
): Promise<string | undefined> {
  try {
    const value = ctx ? await readProviderSecret(ctx, key) : await revealSecret(key);
    return value.length > 0 ? value : undefined;
  } catch (err) {
    if (err instanceof StackError && err.code === "PHANTOM_TRUSTED_TERMINAL_REQUIRED") {
      revealRefusals.getStore()?.add(key);
    }
    return undefined;
  }
}

/**
 * Prompt the user for a credential. When the host supplies `ctx.prompt` (the
 * CLI always does), the request goes through it — the CLI pauses its spinner,
 * runs a @clack prompt, then resumes. This is the ONLY safe way to read a
 * credential while a spinner is running: writing the prompt to stderr directly
 * gets clobbered by the spinner's repaint and `stack add` looks like it hung.
 *
 * Falls back to a bare stderr-prompt + stdin read for non-CLI hosts and tests,
 * where no spinner is competing for the terminal.
 */
export async function promptSecret(
  ctx: ProviderContext,
  req: { message: string; howTo?: string },
): Promise<string> {
  if (ctx.prompt) {
    return (await ctx.prompt({ message: req.message, howTo: req.howTo, secret: true })).trim();
  }
  if (req.howTo) process.stderr.write(`\n  ${req.howTo}\n`);
  process.stderr.write(`  ${req.message}: `);
  return (await readLine()).trim();
}

/**
 * Read a single line from stdin. Used by `promptSecret`'s non-CLI fallback when
 * no host prompt is configured. Resumes stdin, reads until newline, then
 * pauses stdin so the parent process doesn't hang waiting for EOF.
 */
async function readLine(): Promise<string> {
  return new Promise((resolve) => {
    let buf = "";
    const onData = (chunk: Buffer) => {
      buf += chunk.toString();
      if (buf.includes("\n")) {
        process.stdin.off("data", onData);
        process.stdin.pause();
        resolve(buf.split("\n")[0]);
      }
    };
    process.stdin.resume();
    process.stdin.on("data", onData);
  });
}

/**
 * Idempotent GET wrapper for the `verify` closures used by api-key providers
 * (and for any other read-only provider call). Thin shim around
 * `fetchWithRetry` that forces `idempotent: true` — callers are always
 * verifying a credential via a read-only endpoint, so retrying transient
 * 429/5xx is always safe. Keeps each provider's `verify` free of retry glue.
 */
export function verifyFetch(
  input: string | URL | Request,
  init?: RequestInit,
  opts?: RetryOptions,
): Promise<Response> {
  return fetchWithRetry(input, init, { ...opts, idempotent: true });
}

/**
 * The one credential check every provider `verify` and identity probe runs:
 * a retried read-only call (`verifyFetch`), then `pick` maps the JSON body to
 * the identity record. A non-2xx answer, a network error, a bad body or a
 * throwing `pick` all return `undefined`, so a verify never throws.
 */
export async function verifyJson<T>(
  input: string,
  init: RequestInit | undefined,
  pick: (body: T) => Record<string, string> | undefined,
): Promise<Record<string, string> | undefined> {
  try {
    const res = await verifyFetch(input, init);
    if (!res.ok) return undefined;
    return pick((await res.json()) as T);
  } catch {
    return undefined;
  }
}

/**
 * Redact all but the last `keepLast` characters of a secret for safe display.
 * Always show at least a few asterisks so log lines that include the redacted
 * value still read clearly. Short strings get fully hidden — the suffix alone
 * could be enough to bruteforce a 6-char token.
 *
 * Usage: `ctx.log({ msg: \`token ${scrub(t)} rejected\` })` prints
 * `token ****abcd rejected`, never the raw secret.
 */
export function scrub(value: string, keepLast = 4): string {
  if (!value) return "";
  if (value.length <= keepLast) return "****";
  return `****${value.slice(-keepLast)}`;
}

/**
 * `Authorization: Bearer` request headers for provider API calls. `extra`
 * merges per-endpoint fields (content-type, Accept, User-Agent) so providers
 * stop declaring a private `authHeaders` copy each.
 */
export function bearerHeaders(
  token: string,
  extra?: Record<string, string>,
): Record<string, string> {
  return { Authorization: `Bearer ${token}`, ...extra };
}

/** `bearerHeaders` plus a JSON `content-type`, for providers that POST/PATCH JSON. */
export function jsonBearerHeaders(
  token: string,
  extra?: Record<string, string>,
): Record<string, string> {
  return bearerHeaders(token, { "content-type": "application/json", ...extra });
}

/** String-valued entries of a provider identity payload (other types dropped). */
export function stringFields(body: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(body)) if (typeof v === "string") out[k] = v;
  return out;
}

/** Default `stack-<base36 timestamp>` name for an auto-provisioned resource. */
export function generatedResourceName(): string {
  return `stack-${Date.now().toString(36)}`;
}

interface PastedLoginSpec {
  /** Vault key + canonical .env name for the pasted credential. */
  secretName: string;
  /** Provider API check: identity object on acceptance, undefined on rejection. */
  verify(token: string): Promise<Record<string, string> | undefined>;
  /** `promptSecret` request for the fresh credential. */
  prompt: { message: string; howTo?: string };
  messages: {
    /** Error text when a headless session has no usable credential. */
    required: string;
    /** Error text when the freshly pasted credential is rejected. */
    invalid: string;
    /** Error text when nothing was pasted; when unset, the empty value goes to `verify`. */
    empty?: string;
  };
}

interface PatLoginSpec extends PastedLoginSpec {
  messages: PastedLoginSpec["messages"] & {
    /** Warn-level log when the cached credential fails verification. */
    cachedInvalid: string;
  };
}

/**
 * Shared login for the PAT and API-key providers (Neon, Vercel, Turso, Sentry,
 * Cloudflare, and every `makeApiKeyProvider`): reuse a still-valid cached
 * credential without prompting, otherwise fall through to `pastedLogin`.
 */
export async function patLogin(
  ctx: ProviderContext,
  provider: { name: string },
  spec: PatLoginSpec,
): Promise<AuthHandle> {
  const cached = await tryRevealSecret(spec.secretName, ctx);
  if (cached) {
    const identity = await spec.verify(cached);
    if (identity) {
      acceptVerifiedExisting(ctx, spec.secretName, cached);
      return { token: cached, identity };
    }
    ctx.log({ level: "warn", msg: spec.messages.cachedInvalid });
  }
  return pastedLogin(ctx, provider, spec);
}

/**
 * The paste-a-credential path: prompt, verify and stage a fresh credential.
 * `patLogin` ends here; the OAuth providers (GitHub, Supabase) call it
 * directly as their fallback when no OAuth client is configured.
 */
export async function pastedLogin(
  ctx: ProviderContext,
  provider: { name: string },
  spec: PastedLoginSpec,
): Promise<AuthHandle> {
  const code = provider.name.toUpperCase();
  if (!ctx.interactive) throw new StackError(`${code}_AUTH_REQUIRED`, spec.messages.required);
  const token = await promptSecret(ctx, spec.prompt);
  if (!token && spec.messages.empty !== undefined) {
    throw new StackError(`${code}_AUTH_REQUIRED`, spec.messages.empty);
  }
  const identity = await spec.verify(token);
  if (!identity) throw new StackError(`${code}_AUTH_INVALID`, spec.messages.invalid);
  // Explicit login writes now; addService owns deferred credential inputs.
  await storeProviderSecret(ctx, spec.secretName, token);
  return { token, identity };
}

// Healthcheck details. `stack doctor` and `stack info` print them verbatim
// after the service name, so each says what is wrong and what to run. The
// generic next step (`stack doctor --fix`) cannot repair any of these.

/**
 * No resource id for this service on this machine. `.stack.local.toml` is not
 * committed, so a fresh clone of a project starts here.
 */
export function noResourceDetail(provider: string, idShape = "<id>"): string {
  return `no resource id recorded on this machine. Attach the existing resource with \`stack add ${provider} --use ${idShape}\`.`;
}

/** The stored credential works, but the recorded resource did not answer to it. */
function resourceNotFoundDetail(provider: string, id: string): string {
  return `${id} not found (deleted, or owned by another account). Attach the right resource with \`stack add ${provider} --use <id>\`, or drop the service with \`stack remove ${provider}\`.`;
}

/** A health probe answered with a failure status. */
export function httpHealthDetail(status: number, provider: string, id: string): string {
  if (status === 404) return resourceNotFoundDetail(provider, id);
  const fix = httpStatusFix(status, provider);
  return fix ? `HTTP ${status}. ${fix}` : `HTTP ${status}`;
}

/**
 * The stored credential did not verify. A provider's `verify` answers the
 * same for a rejection and for a network failure, so the detail says both.
 * Phantom never replaces a stored secret, so a revoked one has to be removed
 * before `stack login` can store its replacement.
 */
export function unverifiedCredentialDetail(
  noun: string,
  provider: string,
  secretNames: string[],
): string {
  const removals = secretNames.map((name) => `\`phantom remove ${name}\``).join(" and ");
  return `${noun} did not verify: ${provider} rejected it, or could not be reached. Retry when online; if it was revoked, run ${removals} in your terminal, then \`stack login ${provider}\`.`;
}

/**
 * Shared `healthcheck` for providers whose only health signal is the stored
 * credential: re-run `verify` against it and time the call.
 */
export async function credentialHealth(
  ctx: ProviderContext,
  provider: string,
  secretName: string,
  verify: (credential: string) => Promise<unknown>,
  noun: "token" | "key",
): Promise<HealthStatus> {
  const credential = await tryRevealSecret(secretName, ctx);
  if (!credential) return { kind: "error", detail: `${secretName} missing from vault` };
  const start = Date.now();
  const identity = await verify(credential);
  const latencyMs = Date.now() - start;
  return identity
    ? { kind: "ok", latencyMs }
    : { kind: "error", detail: unverifiedCredentialDetail(noun, provider, [secretName]) };
}

/**
 * Shared provider `deprovision`: issue one exact DELETE. A transport failure
 * means the resource's absence is unconfirmed — transport details can carry
 * credentials, so they are never reflected. Only the provider-documented
 * completion statuses (`admitted`) count as deleted; every other status fails
 * with the bounded HTTP code and never the response body.
 */
export async function deleteUpstreamResource(
  url: string,
  headers: NonNullable<RequestInit["headers"]>,
  provider: { name: string; displayName: string },
  admitted: (status: number) => boolean,
  refusal: string,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, { method: "DELETE", headers });
  } catch {
    throw new StackError(
      `${provider.name.toUpperCase()}_DELETE_UNCONFIRMED`,
      `${provider.displayName} resource deletion could not be confirmed.`,
    );
  }
  if (admitted(res.status)) return;
  // Keep the bounded status, never the remote response body or secret values.
  throw apiError(`${provider.name.toUpperCase()}_DELETE_FAILED`, refusal, res.status);
}
