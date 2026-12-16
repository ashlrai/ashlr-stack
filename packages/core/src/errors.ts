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
  switch (code) {
    case "OAUTH_TIMEOUT":
      return "Retry and finish the browser sign-in within the time limit.";
    case "OAUTH_DENIED":
      return "Retry and approve access in the browser, or paste an API key instead.";
    case "OAUTH_STATE_MISMATCH":
      return "Close old sign-in tabs and retry once; do not reuse an earlier link.";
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
  constructor(code: string, message: string, options?: { cause?: unknown }) {
    const hint = fixHintFor(code);
    super(hint && !message.includes(hint) ? `${message} ${hint}` : message, options);
    this.name = "StackError";
    this.code = code;
  }
}

export class ProviderNotFoundError extends StackError {
  constructor(name: string) {
    super(
      "PROVIDER_NOT_FOUND",
      `No provider registered for "${name}". Run \`stack providers\` to list them.`,
    );
  }
}

export class PhantomNotInstalledError extends StackError {
  constructor() {
    super(
      "PHANTOM_NOT_INSTALLED",
      "Phantom Secrets is required but not found on PATH. Install with: brew install ashlrai/phantom/phantom",
    );
  }
}

export class ConfigNotFoundError extends StackError {
  constructor(path: string) {
    super("CONFIG_NOT_FOUND", `No .stack.toml at ${path}. Run \`stack init\` first.`);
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
