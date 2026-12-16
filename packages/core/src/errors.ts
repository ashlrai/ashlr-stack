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
    return `Check the ${provider} account's plan limits and the reason above, then run \`stack add ${provider}\` again.`;
  if (code.endsWith("_DELETE_UNCONFIRMED") || code.endsWith("_DELETE_FAILED"))
    return `Check the resource in the ${provider} dashboard; Stack kept your local config, so retry once it is gone or reachable.`;
  if (
    /^(SUPABASE_(ORGS|PROJECT|KEYS)_FAILED|TURSO_TOKEN_FAILED|SENTRY_API_ERROR|VERCEL_API_ERROR)$/.test(
      code,
    )
  )
    return `The token may have expired or lack scope. Run \`stack login ${provider}\`, then retry.`;
  switch (code) {
    case "PHANTOM_EXEC_FAILED":
      return "Run `stack doctor` to check Phantom Secrets, fix what it reports, then retry.";
    case "PHANTOM_METADATA_UNAVAILABLE":
    case "PHANTOM_OUTPUT_UNRECOGNIZED":
      return "Upgrade Phantom Secrets with `brew upgrade ashlrai/phantom/phantom` (0.7.9 or newer), then retry.";
    case "PHANTOM_PROJECT_NOT_INITIALIZED":
      return "Run `phantom init --empty` in a terminal you trust, then retry.";
    case "PHANTOM_SECRET_EXISTS":
      return "Run `phantom list` to see stored names and `phantom remove <KEY>` in a terminal to clear it, then retry.";
    case "PHANTOM_SECRET_VALUE_UNSUPPORTED":
      return "Remove the line breaks from the value and retry.";
    case "PHANTOM_TRUSTED_TERMINAL_REQUIRED":
      return "Run `phantom reveal <KEY>` yourself in a terminal, or `stack login <provider>` to enter a fresh credential.";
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
    case "SERVICE_ALREADY_ADDED":
      return "Run `stack list` to see it, or `stack remove <provider>` first to add it again.";
    case "ADD_SERVICE_PARTIAL_FAILURE":
      return "Look for a leftover resource in the provider dashboard and delete it, then run `stack add <provider>` again.";
    case "INVALID_RECIPE_ID":
      return "Example: `stack apply my-recipe`.";
    case "SUPABASE_KEYS_MISSING":
    case "NEON_CONNECTION_UNAVAILABLE":
      return "Wait until the project finishes provisioning in the dashboard, then run `stack add <provider> --use <id>`.";
    case "TURSO_DELETE_ID_INVALID":
      return "Check the resource id in `stack list`; it must look like `<org>/<database>`.";
    case "VERCEL_BAD_RESOURCE_ID":
      return "Example: `stack add vercel --use my-project`.";
    case "AWS_AUTH_MALFORMED":
      return "Run `stack login aws` and enter the key as accessKeyId:secretAccessKey.";
    case "SENTRY_BAD_RESOURCE_ID":
      return "Example: `stack add sentry --use my-org/my-project`.";
    case "OAUTH_SERVER_ERROR":
      return "Free the local callback port or retry; you can also paste an API key instead.";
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
  constructor(code: string, message: string, options?: { cause?: unknown; hint?: false }) {
    const hint = options?.hint === false ? undefined : fixHintFor(code);
    super(
      hint && !message.includes(hint) ? `${message} ${hint}` : message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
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

export class ConfigInvalidError extends StackError {
  constructor(
    filename: ".stack.toml" | ".stack.local.toml",
    path: string,
    reason: string,
    options?: { cause?: unknown },
  ) {
    const fix =
      filename === ".stack.toml"
        ? "Fix the TOML syntax in that file or recreate it with `stack init --force`, then retry."
        : "Fix its TOML syntax or delete that local-only file, then run `stack doctor` to verify.";
    super("CONFIG_INVALID", `Could not parse ${filename} at ${path} (${reason}). ${fix}`, options);
    this.name = "ConfigInvalidError";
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
