import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** `err.message` for an Error, otherwise `String(err)`. The one place this is spelled out. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** True for a Node fs/spawn error whose `code` is ENOENT. The one place this is spelled out. */
export function isEnoent(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT";
}

const PHANTOM_RELEASES = "https://github.com/ashlrai/phantom-secrets/releases";

/**
 * The command that installs or upgrades Phantom Secrets on `platform`: the
 * Homebrew tap on macOS, Phantom's install script on Linux. Null on Windows,
 * where the only path is a release download. Every "install Phantom" message
 * takes its command from here, so none tells a Linux user to run `brew`.
 */
export function phantomInstallCommand(
  action: "install" | "upgrade" = "install",
  platform: string = process.platform,
): string | null {
  if (platform === "darwin") return `brew ${action} ashlrai/phantom/phantom`;
  if (platform === "win32") return null;
  return "curl -fsSL https://phm.dev/install.sh | bash";
}

/** `phantomInstallCommand` as an imperative clause with no closing period. */
export function phantomInstallFix(
  action: "install" | "upgrade" = "install",
  platform: string = process.platform,
): string {
  const command = phantomInstallCommand(action, platform);
  const verb = action === "install" ? "Install" : "Upgrade";
  return command
    ? `${verb} Phantom Secrets with \`${command}\``
    : `${verb} Phantom Secrets from ${PHANTOM_RELEASES} (download the Windows ZIP and put its executables on PATH)`;
}

/**
 * Next step for the failures users hit most, keyed by error code. Appended to
 * the message once, in the constructor, so every surface that prints
 * `err.message` (CLI, `--json`, `stack apply` summaries) shows what to run.
 */
export function fixHintFor(code: string): string | undefined {
  const provider = code.split("_")[0]?.toLowerCase() ?? "";
  if (code.endsWith("_AUTH_REQUIRED"))
    return `Run \`stack login ${provider}\` in a terminal, then retry.`;
  if (code.endsWith("_AUTH_INVALID"))
    return `Create a fresh credential in the ${provider} dashboard, then run \`stack login ${provider}\`.`;
  if (code.endsWith("_NO_ORGS") || code.endsWith("_NO_ACCOUNT"))
    return `Use a credential that can see an organization or account, then run \`stack login ${provider}\`.`;
  if (code.endsWith("_PROJECT_NOT_FOUND"))
    return `Check the id in the ${provider} dashboard, or drop --use to create a new one.`;
  if (code.endsWith("_CREATE_FAILED"))
    return `Check the ${provider} dashboard for the cause (often a plan limit or a name already in use), then run \`stack add ${provider}\` again.`;
  if (code.endsWith("_DELETE_UNCONFIRMED") || code.endsWith("_DELETE_FAILED"))
    return `Check the resource in the ${provider} dashboard; Stack kept your local config, so retry once it is gone or reachable.`;
  if (
    /^(SUPABASE_(ORGS|PROJECT|KEYS)_FAILED|TURSO_TOKEN_FAILED|SENTRY_API_ERROR|VERCEL_API_ERROR|NEON_API_ERROR)$/.test(
      code,
    )
  )
    return `The token may have expired or lack scope. Run \`stack login ${provider}\`, then retry.`;
  switch (code) {
    case "PHANTOM_EXEC_FAILED":
      return "Run `stack doctor` to check Phantom Secrets, fix what it reports, then retry.";
    case "PHANTOM_TIMEOUT":
      return `Run the same \`phantom\` command in a terminal to see where it hangs. If it hangs there too: ${phantomInstallFix("upgrade")}, then retry.`;
    case "PHANTOM_METADATA_UNAVAILABLE":
    case "PHANTOM_OUTPUT_UNRECOGNIZED":
      return `${phantomInstallFix("upgrade")} (Stack needs 0.7.9 or newer), then retry.`;
    case "PHANTOM_PROJECT_NOT_INITIALIZED":
      return "Run `phantom init --empty` in your own terminal, then retry.";
    case "PHANTOM_SECRET_VALUE_UNSUPPORTED":
      return "Remove the line breaks from the value and retry.";
    case "RESOURCE_CREDENTIAL_UNCONFIRMED":
      return "Run `phantom list` to see what was stored, remove a leftover with `phantom remove <KEY>`, then retry.";
    case "CREDENTIAL_EXISTING_UNCONFIRMED":
      return "Run `stack login <provider>` to verify the stored credential, then retry.";
    case "CREDENTIAL_INPUT_CONFLICT":
      return "Give one credential source only: unset the extra env var or flag, then retry.";
    case "CREDENTIAL_SCOPE_REQUIRED":
    case "CREDENTIAL_SCOPE_CLOSED":
    case "CREDENTIAL_PHASE_CLOSED":
      return "This is a Stack bug, not your setup. Retry once; if it repeats, rerun with --debug and report it.";
    case "CONFIG_INVALID":
      return "Fix the syntax at that line (it is plain TOML), then retry.";
    case "NETWORK_UNREACHABLE":
      return "Check your internet connection, proxy or VPN, then retry.";
    case "ONBOARD_MANIFEST_INVALID":
      return "Keep the manifest and backups. Repair the manifest, then retry `stack onboard --undo`.";
    case "INVALID_RECIPE_ID":
      return "Example: `stack apply my-recipe`.";
    case "SUPABASE_KEYS_MISSING":
    case "NEON_CONNECTION_UNAVAILABLE":
      return `Wait until the project finishes provisioning in the ${provider} dashboard, then run \`stack add ${provider} --use <id>\`.`;
    case "TURSO_DELETE_ID_INVALID":
      return "Check the resource id in `stack list`; it must look like `<org>/<database>`.";
    case "TURSO_RESOURCE_ID_INVALID":
      return "Example: `stack add turso --use my-org/my-database`.";
    case "VERCEL_BAD_RESOURCE_ID":
      return "Example: `stack add vercel --use my-project`.";
    case "AWS_AUTH_MALFORMED":
      return "Run `stack login aws` and enter the key as accessKeyId:secretAccessKey.";
    case "SENTRY_BAD_RESOURCE_ID":
      return "Example: `stack add sentry --use my-org/my-project`.";
    case "OAUTH_SERVER_ERROR":
      return "Retry; if it repeats, paste an API key at the prompt instead of signing in through the browser.";
    case "RECIPE_NOT_FOUND":
      return "Recipes live in .stack/recipes; run `stack apply` with no id to pick one.";
    case "INVALID_RECIPE":
      return "Fix the TOML syntax in that file, or re-save the recipe.";
    case "UNKNOWN_PROVIDER_IN_RECIPE":
      return "Run `stack providers` for valid names and fix the recipe.";
    case "OAUTH_TIMEOUT":
      return "Retry and finish the browser sign-in within the time limit.";
    case "OAUTH_DENIED":
      return "Retry and approve access in the browser, or paste an API key instead.";
    case "OAUTH_STATE_MISMATCH":
      return "Close old sign-in tabs and run the command again; do not reuse an earlier link.";
    case "OAUTH_TOKEN_EXCHANGE_FAILED":
      return "Retry the sign-in; if it keeps failing, paste an API key instead.";
    case "GITHUB_DEVICE_TIMEOUT":
    case "GITHUB_DEVICE_FAILED":
    case "GITHUB_DEVICE_START_FAILED":
      return "Run `stack login github` again, or set GITHUB_STACK_CLIENT_ID / paste a PAT.";
    default:
      return undefined;
  }
}

export class StackError extends Error {
  readonly code: string;
  /**
   * `hint: false` keeps the code's generic fix hint off a message that already
   * names a more specific command (two different commands read as a riddle).
   */
  constructor(code: string, message: string, options?: { cause?: unknown; hint?: false }) {
    const hint = options?.hint === false ? undefined : fixHintFor(code);
    super(
      hint && !message.includes(hint) ? `${message} ${hint}` : message,
      options && "cause" in options ? { cause: options.cause } : undefined,
    );
    this.name = "StackError";
    this.code = code;
  }
}

/**
 * Why a provider API refused, and the fix, by HTTP status. Undefined for a
 * status that says nothing on its own (400, 404, 422, ...).
 */
export function httpStatusFix(status: number, provider: string): string | undefined {
  if (status === 401)
    return `The stored ${provider} credential was rejected (expired or revoked). Run \`stack login ${provider}\`, then retry.`;
  if (status === 403)
    return `The stored ${provider} credential is not allowed to do this. Create one with the needed scope in the ${provider} dashboard, run \`stack login ${provider}\`, then retry.`;
  if (status === 402)
    return `The ${provider} account has reached a plan or billing limit. Free a slot or upgrade in the ${provider} dashboard, then retry.`;
  if (status === 429) return `${provider} is rate limiting requests. Wait a minute, then retry.`;
  if (status >= 500)
    return `${provider} had a server error, so this is not your setup. Wait a few minutes, then retry.`;
  return undefined;
}

/**
 * A provider API answered with a failure status. One shape for every
 * provider: `<what> (HTTP <status>[: <reason>]). <fix>`. The fix follows the
 * status (a 401 needs `stack login`, a 503 needs patience) and falls back to
 * the code's generic hint. `reason` is the provider's own short explanation
 * (see `responseReason` in http.ts); callers that must not echo a response
 * body leave it out. The provider name comes from the code's prefix.
 */
export function apiError(code: string, what: string, status: number, reason?: string): StackError {
  const provider = code.split("_")[0].toLowerCase();
  let fix = httpStatusFix(status, provider);
  if (fix && status >= 500 && code.endsWith("_CREATE_FAILED"))
    fix += ` Check the ${provider} dashboard first: the resource may have been created anyway.`;
  if (fix && code.endsWith("_DELETE_FAILED")) fix += " Stack kept your local config.";
  fix ??= fixHintFor(code);
  const head = `${what} (HTTP ${status}${reason ? `: ${reason}` : ""}).`;
  return new StackError(code, fix ? `${head} ${fix}` : head, { hint: false });
}

/**
 * Edit distance where swapping two adjacent letters costs 1 (optimal string
 * alignment). Plain Levenshtein charges a transposition 2, so `stack_lsit`
 * tied `stack_init` with `stack_list` and the wrong name could win.
 */
function editDistance(a: string, b: string): number {
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        row[j] = Math.min(row[j], prev2[j - 2] + 1);
    }
    prev2 = prev;
    prev = row;
  }
  return prev[b.length];
}

/**
 * The candidate within `max` edits of `name` (case-insensitive), if any. The
 * limit shrinks for short names (one edit per three letters), so `mcp` does
 * not "mean" `ci` and `token` does not "mean" `open`.
 */
export function closestName(name: string, candidates: string[], max = 2): string | undefined {
  // `ver` is not near `vercel` by edit distance, but it is plainly a prefix:
  // accept a prefix of 3+ letters when exactly one candidate starts with it.
  if (max > 0 && name.length >= 3) {
    const lower = name.toLowerCase();
    const starts = candidates.filter((n) => n.toLowerCase().startsWith(lower));
    if (starts.length === 1) return starts[0];
  }
  const limit = Math.min(max, Math.max(1, Math.floor(name.length / 3)));
  const best = candidates
    .map((n) => ({ n, d: editDistance(name.toLowerCase(), n.toLowerCase()) }))
    .sort((x, y) => x.d - y.d)[0];
  return best && best.d <= limit ? best.n : undefined;
}

export class ProviderNotFoundError extends StackError {
  /**
   * `known`: registered names, used to suggest the one a typo meant.
   * `service`: the `.stack.toml` entry that names the provider. With it the
   * message points at the line to fix instead of at a name the user never typed.
   * `command`: what the name was typed into (`stack login`), so a typo
   * suggestion is the exact command to run next.
   */
  constructor(name: string, known: string[] = [], service?: string, command?: string) {
    const near = closestName(name, known);
    const meant = near ? ` Did you mean ${command ? `\`${command} ${near}\`` : near}?` : "";
    super(
      "PROVIDER_NOT_FOUND",
      service === undefined
        ? `No provider registered for "${name}".${meant} Run \`stack providers\` to list them.`
        : `Service "${service}" in .stack.toml uses provider "${name}", which Stack does not know.${meant} Set \`provider\` under [services.${service}] to a name from \`stack providers\`, or drop the entry with \`stack remove ${service}\`.`,
    );
  }
}

/**
 * A TOML file Stack reads (`.stack.toml`, `.stack.local.toml`, a recipe)
 * failed to parse. Names the file and the line instead of smol-toml's bare
 * "Invalid TOML document" plus a code frame.
 */
export class ConfigInvalidError extends StackError {
  constructor(path: string, cause: unknown) {
    const line = (cause as { line?: unknown })?.line;
    const raw = errorMessage(cause);
    // smol-toml: "Invalid TOML document: <reason>\n\n<code frame>".
    const reason = raw.split("\n")[0].replace(/^Invalid TOML document:\s*/, "");
    const where = typeof line === "number" ? ` at line ${line}` : "";
    super("CONFIG_INVALID", `${path} is not valid TOML${where}: ${reason}.`, { cause });
  }
}

export class PhantomNotInstalledError extends StackError {
  constructor() {
    super(
      "PHANTOM_NOT_INSTALLED",
      `Phantom Secrets is not installed (no \`phantom\` on PATH), and Stack keeps every secret in it. ${phantomInstallFix()}, then retry.`,
    );
  }
}

/**
 * The nearest directory above `dir` that holds `name`, if any. Stack reads
 * `.stack.toml` from the working directory only, so the usual cause of "no
 * .stack.toml" in a real project is running from a subdirectory.
 */
function ancestorWith(start: string, name: string): string | undefined {
  // dirname("/") is "/": stop at the filesystem root.
  for (let dir = start, up = dirname(start); up !== dir; dir = up, up = dirname(up)) {
    if (existsSync(join(up, name))) return up;
  }
  return undefined;
}

export class ConfigNotFoundError extends StackError {
  constructor(path: string) {
    // A parent's config means "wrong directory", where `stack init` would
    // start a second, empty project inside the real one.
    const parent = ancestorWith(dirname(path), basename(path));
    super(
      "CONFIG_NOT_FOUND",
      parent
        ? `No .stack.toml at ${path}. Stack reads it from the current directory only: run \`cd ${parent}\` (the project root), then retry, or \`stack init\` to start a separate project here.`
        : `No .stack.toml at ${path}. Run \`stack init\` first.`,
    );
  }
}

export class SourceDirectoryNotFoundError extends StackError {
  constructor(path: string, options?: { cause?: unknown }) {
    super(
      "SOURCE_DIRECTORY_NOT_FOUND",
      `Source directory not found: ${path}. Check the path, or run from your project root.`,
      options,
    );
  }
}

// ---------------------------------------------------------------------------
// Filesystem failures — raw Node errors ("EACCES: permission denied, open
// '/x/.stack.toml'") name neither the fix nor, clearly, the file's role.
// ---------------------------------------------------------------------------

/** Plain-English reason for a Node fs error, or undefined when unrecognized. */
export function describeFsFailure(cause: unknown): string | undefined {
  switch ((cause as NodeJS.ErrnoException | undefined)?.code) {
    case "EACCES":
    case "EPERM":
      return "permission denied";
    case "EISDIR":
      return "it is a directory, not a file";
    case "ENOTDIR":
      return "a path component is not a directory";
    case "EEXIST":
      // `mkdir -p` onto a path that exists as a *file* reports EEXIST.
      return "a file exists where a directory is needed";
    case "ENOENT":
      return "it does not exist";
    case "ENOSPC":
      return "the disk is full";
    case "EROFS":
      return "the filesystem is read-only";
    case "EMFILE":
    case "ENFILE":
      return "too many files are open";
    case "ENOTEMPTY":
      return "the directory is not empty";
    case "EBUSY":
      return "it is in use by another program";
    default:
      return undefined;
  }
}

/**
 * The closest ancestor of `path` that exists. A write under a directory Stack
 * was still creating (`.stack/recipes/x.toml`) fails on that ancestor, so it is
 * the one to make writable; `chmod` on the missing parent would fail too.
 * Never the filesystem root: when only the root exists, keep the direct parent.
 */
function nearestExistingDir(path: string): string {
  const parent = dirname(path);
  let dir = parent;
  while (!existsSync(dir)) dir = dirname(dir);
  return dirname(dir) === dir ? parent : dir;
}

function fsFixFor(
  code: string | undefined,
  action: "read" | "write" | "access",
  path: string,
): string {
  switch (code) {
    case "EACCES":
    case "EPERM": {
      if (action === "read")
        return `Check the file's permissions (\`chmod u+r ${path}\`), then retry.`;
      if (action === "access")
        return `Check the permissions on it and its folder (\`chmod u+rw ${path}\`), then retry.`;
      const dir = nearestExistingDir(path);
      return `Check that ${dir} is writable (\`chmod u+w ${dir}\`), then retry.`;
    }
    case "EISDIR":
    case "ENOTDIR":
    case "EEXIST":
      return "Remove or rename it, then retry.";
    case "ENOSPC":
      return "Free disk space, then retry.";
    case "EROFS":
      return "Run the command in a writable location.";
    case "EMFILE":
    case "ENFILE":
      return "Close other programs or raise the open-file limit (`ulimit -n`), then retry.";
    case "ENOTEMPTY":
      return "Empty the directory or rename it, then retry.";
    case "EBUSY":
      return "Close the program using it, then retry.";
    case "ENOENT":
      return "It may have been removed while the command ran; retry.";
    default:
      return "Check the path and permissions, then retry; add --debug for the underlying error.";
  }
}

/**
 * A file Stack needed to read or write refused (`EACCES`, `EISDIR`, `ENOSPC`,
 * ...). `code` keeps the call site's semantic name (`CONFIG_UNREADABLE`,
 * `REGISTRY_UNWRITABLE`, ...) for `--json` consumers; the fix is errno-specific
 * so it is baked into the message (`hint: false`). `label` overrides the
 * default `read|write <path>` subject when the file's role names it better.
 */
export function fsError(
  code: string,
  action: "read" | "write",
  path: string,
  cause: unknown,
  label?: string,
): StackError {
  const err = cause as NodeJS.ErrnoException | undefined;
  const reason = describeFsFailure(cause) ?? errorMessage(cause);
  return new StackError(
    code,
    `Cannot ${label ?? `${action} ${path}`}: ${reason}. ${fsFixFor(err?.code, action, path)}`,
    { cause, hint: false },
  );
}

const NETWORK_CODES = new Set([
  "ENOTFOUND",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENETDOWN",
  "EHOSTDOWN",
  "ECONNABORTED",
  "EAI_NONAME",
  "EAI_NODATA",
  "EAI_FAIL",
  "EPROTO",
  "ConnectionRefused",
  "ConnectionClosed",
  "FailedToOpenSocket",
]);

/**
 * Certificate-verification failures usually mean something on the path (a
 * corporate proxy, VPN, or antivirus) is intercepting HTTPS. Distinct from a
 * plain network failure: the fix is trusting the interceptor's CA or leaving
 * that network, not "check your connection".
 */
const TLS_CERT_CODES = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "UNABLE_TO_VERIFY_CERT_SIGNATURE",
  "CERT_HAS_EXPIRED",
  "CERT_CHAIN_TOO_LONG",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** undici (Node fetch) failure codes, carried on the error's `cause`. */
const FETCH_TIMEOUT_CODES = new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);
const FETCH_LOST_CODES = new Set([
  "UND_ERR_SOCKET",
  "UND_ERR_ABORTED",
  "UND_ERR_DESTROYED",
  "UND_ERR_CLOSED",
]);

/**
 * One line for an error no command anticipated (a raw Node fs/network error, a
 * bad JSON file), in the same `what happened, why, what to run` shape as the
 * rest of Stack. Stack's own errors and plain messages pass through unchanged;
 * the stack trace stays behind `--debug` in the caller.
 */
export function explainUnexpected(err: unknown): string {
  const message = errorMessage(err);
  if (err instanceof StackError || typeof err !== "object" || err === null) return message;
  // Node's fetch can reject with an AggregateError (one failure per tried
  // address); the actionable errno is on the first inner error.
  if (err instanceof AggregateError && err.errors.length > 0)
    return explainUnexpected(err.errors[0]);
  const e = err as NodeJS.ErrnoException & { cause?: unknown };
  // `fetch failed` wraps its real cause the same way.
  const inner = e.cause instanceof AggregateError ? e.cause.errors[0] : e.cause;
  const causeCode =
    typeof (inner as { code?: unknown } | undefined)?.code === "string"
      ? (inner as { code: string }).code
      : undefined;
  const code = e.code ?? causeCode;
  if (typeof code === "string") {
    if (TLS_CERT_CODES.has(code))
      return `A secure connection failed certificate verification (${code}). A proxy, VPN or antivirus is likely intercepting HTTPS; trust its CA certificate (for example NODE_EXTRA_CA_CERTS=/path/to/ca.pem), or retry on a different network.`;
    if (FETCH_TIMEOUT_CODES.has(code))
      return `A request timed out waiting for the server (${code}). Check the endpoint and your connection, then retry.`;
    if (FETCH_LOST_CODES.has(code))
      return `The connection was lost mid-request (${code}). Check your network, proxy or VPN, then retry.`;
    if (NETWORK_CODES.has(code))
      return `A network request failed (${code}). Check your internet connection, proxy or VPN, then retry.`;
    if (code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND")
      return `Stack's installation is incomplete — a required module is missing (${code}). Reinstall with \`npm install --global @ashlr/stack@latest\`, then retry.`;
  }
  if (e.code === "EADDRINUSE")
    return "That port is already in use. Stop the process using it or pass a different --port, then retry.";
  // A failed child process reports `syscall: "spawn <cmd>"` (or "spawnSync
  // <cmd>") and `path: <cmd>` — before the fs branch turns "spawn git ENOENT"
  // into "Cannot read git".
  const spawned = /^spawn(?:Sync)?\s+(.+)$/.exec(e.syscall ?? "");
  if (spawned) {
    const cmd = spawned[1] as string;
    if (e.code === "ENOENT")
      return `Could not run \`${cmd}\`: it is not installed or not on PATH. Install it or fix PATH, then retry.`;
    const why = describeFsFailure(e);
    return `Could not run \`${cmd}\` (${e.code ?? "unknown error"}${why ? `: ${why}` : ""}). Check that it is installed and executable, then retry.`;
  }
  if (typeof e.path === "string" && describeFsFailure(e)) {
    // A bare `open` failure does not say whether it was a read or a write.
    const action =
      e.syscall === "open"
        ? "access"
        : /^(write|mkdir|rename|unlink|rm|copyfile|mkdtemp)/.test(e.syscall ?? "")
          ? "write"
          : "read";
    return `Cannot ${action} ${e.path}: ${describeFsFailure(e)}. ${fsFixFor(e.code, action, e.path)}`;
  }
  if (err instanceof SyntaxError && /JSON/.test(message))
    return `A file or response Stack read is not valid JSON (${message}). Fix or delete that file, then retry; add --debug to see where.`;
  if (/fetch failed|Unable to connect/i.test(message))
    return "A network request failed. Check your internet connection, proxy or VPN, then retry.";
  // AbortSignal timeouts and fetch aborts surface as DOMExceptions named
  // AbortError/TimeoutError with unhelpful messages ("The operation timed out").
  const name = (err as { name?: unknown }).name;
  if (name === "AbortError" || name === "TimeoutError")
    return "A request timed out or was aborted. Check the connection, then retry.";
  // A language-level error (TypeError, RangeError, ...) is a bug in Stack or a
  // provider, not something the user did. Keep the message for diagnosis and
  // say where the report goes. Ordered last so real fs/network TypeErrors and
  // JSON SyntaxErrors keep their specific messages above.
  if (
    err instanceof TypeError ||
    err instanceof RangeError ||
    err instanceof ReferenceError ||
    err instanceof EvalError ||
    err instanceof URIError ||
    err instanceof SyntaxError
  )
    return `${message} — this looks like a Stack bug, not your setup. Rerun with --debug (or STACK_DEBUG=1) for the trace, then report it.`;
  return message;
}

/**
 * Typed failure payload for `--json` commands, so an agent can tell a failure
 * from a report by `schema` alone. `error` keeps its old meaning. The CLI and
 * the MCP server emit the same shape.
 */
export interface JsonError {
  schema: "ashlr.stack.error/v1";
  error: string;
}

/**
 * The error for a service name that is not in .stack.toml. Names what is
 * configured (or says nothing is), so the caller can retry with a real name
 * instead of running `stack list` first. Pass the services table, not just
 * the names, and a provider name (`supabase`) points at the service that
 * uses it (`[services.db]` with `provider = "supabase"`).
 */
export function notInStackMessage(
  service: string,
  services: readonly string[] | Readonly<Record<string, { provider: string }>>,
): string {
  const table = Array.isArray(services)
    ? undefined
    : (services as Record<string, { provider: string }>);
  const configured = table ? Object.keys(table) : [...(services as readonly string[])];
  if (configured.length === 0) {
    return `${service} is not in this stack, which has no services yet. Add one with \`stack add <provider>\` (see \`stack providers\`).`;
  }
  const usesProvider = table && configured.find((name) => table[name].provider === service);
  // Case-insensitive, within two edits: `Supabase` and `supabse` both name supabase.
  const near = closestName(service, configured);
  const hint = usesProvider
    ? ` Did you mean ${usesProvider}? It uses provider ${service}.`
    : near
      ? ` Did you mean ${near}?`
      : "";
  return `${service} is not in this stack.${hint} Configured services: ${configured.sort().join(", ")}.`;
}

export function jsonError(err: unknown): JsonError {
  return {
    schema: "ashlr.stack.error/v1",
    error: explainUnexpected(err),
  };
}
