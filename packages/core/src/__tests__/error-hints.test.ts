import { describe, expect, test } from "bun:test";
import {
  PhantomNotInstalledError,
  ProviderNotFoundError,
  SourceDirectoryNotFoundError,
  StackError,
  fixHintFor,
  phantomInstallCommand,
  phantomInstallFix,
} from "../errors.ts";

describe("actionable StackError messages", () => {
  const cases: Array<[string, string]> = [
    ["CLOUDFLARE_AUTH_REQUIRED", "`stack login cloudflare`"],
    ["VERCEL_AUTH_REQUIRED", "`stack login vercel`"],
    ["SUPABASE_AUTH_INVALID", "`stack login supabase`"],
    ["NEON_AUTH_INVALID", "`stack login neon`"],
    ["SENTRY_NO_ORGS", "`stack login sentry`"],
    ["CLOUDFLARE_NO_ACCOUNT", "`stack login cloudflare`"],
    ["TURSO_NO_ORGS", "`stack login turso`"],
    ["OAUTH_TIMEOUT", "Retry"],
    ["OAUTH_DENIED", "approve access"],
    ["OAUTH_STATE_MISMATCH", "Close old sign-in tabs"],
    ["OAUTH_TOKEN_EXCHANGE_FAILED", "paste an API key"],
    ["GITHUB_DEVICE_TIMEOUT", "`stack login github`"],
    ["GITHUB_DEVICE_FAILED", "`stack login github`"],
    ["GITHUB_DEVICE_START_FAILED", "`stack login github`"],
    ["VERCEL_PROJECT_NOT_FOUND", "drop --use"],
    ["NEON_CREATE_FAILED", "`stack add neon`"],
    ["SUPABASE_CREATE_FAILED", "`stack add supabase`"],
    ["TURSO_DELETE_FAILED", "turso dashboard"],
    ["VERCEL_DELETE_UNCONFIRMED", "vercel dashboard"],
    ["SUPABASE_KEYS_FAILED", "`stack login supabase`"],
    ["SENTRY_API_ERROR", "`stack login sentry`"],
    ["AWS_AUTH_MALFORMED", "accessKeyId:secretAccessKey"],
    ["SENTRY_BAD_RESOURCE_ID", "--use my-org/my-project"],
    ["OAUTH_SERVER_ERROR", "paste an API key"],
    ["RECIPE_NOT_FOUND", ".stack/recipes"],
    ["INVALID_RECIPE", "TOML"],
    ["UNKNOWN_PROVIDER_IN_RECIPE", "`stack providers`"],
    ["PHANTOM_EXEC_FAILED", "`stack doctor`"],
    ["PHANTOM_TIMEOUT", phantomInstallFix("upgrade")],
    ["PHANTOM_METADATA_UNAVAILABLE", phantomInstallFix("upgrade")],
    ["PHANTOM_OUTPUT_UNRECOGNIZED", phantomInstallFix("upgrade")],
    ["PHANTOM_PROJECT_NOT_INITIALIZED", "`phantom init --empty`"],
    ["PHANTOM_SECRET_VALUE_UNSUPPORTED", "Remove the line breaks"],
    ["RESOURCE_CREDENTIAL_UNCONFIRMED", "`phantom list`"],
    ["CREDENTIAL_EXISTING_UNCONFIRMED", "`stack login <provider>`"],
    ["CREDENTIAL_INPUT_CONFLICT", "one credential source"],
    ["CREDENTIAL_SCOPE_REQUIRED", "--debug"],
    ["CREDENTIAL_SCOPE_CLOSED", "--debug"],
    ["CREDENTIAL_PHASE_CLOSED", "--debug"],
    ["INVALID_RECIPE_ID", "`stack apply my-recipe`"],
    ["SUPABASE_KEYS_MISSING", "`stack add supabase --use <id>`"],
    ["NEON_CONNECTION_UNAVAILABLE", "`stack add neon --use <id>`"],
    ["TURSO_DELETE_ID_INVALID", "<org>/<database>"],
    ["TURSO_RESOURCE_ID_INVALID", "stack add turso --use"],
    ["VERCEL_BAD_RESOURCE_ID", "`stack add vercel --use my-project`"],
  ];
  for (const [code, needle] of cases) {
    test(`${code} says what to run`, () => {
      const err = new StackError(code, "It broke.");
      expect(err.message.startsWith("It broke. ")).toBe(true);
      expect(err.message).toContain(needle);
      expect(err.code).toBe(code);
    });
  }

  test("unmapped codes keep their message", () => {
    expect(fixHintFor("SOMETHING_ELSE")).toBeUndefined();
    expect(new StackError("SOMETHING_ELSE", "plain").message).toBe("plain");
  });

  test("hint is not appended twice", () => {
    const once = new StackError("VERCEL_AUTH_REQUIRED", "x").message;
    expect(new StackError("VERCEL_AUTH_REQUIRED", once).message).toBe(once);
  });

  test("typed errors name the next command", () => {
    expect(new ProviderNotFoundError("nope").message).toContain("`stack providers`");
    expect(new SourceDirectoryNotFoundError("/x").message).toContain("project root");
    expect(new PhantomNotInstalledError().message).toContain(phantomInstallFix());
  });
});

describe("plain-Error messages name the fix", () => {
  test("gateway URL errors say how to set the variable", async () => {
    const { assertGatewayUrl } = await import("../base-urls.ts");
    expect(() => assertGatewayUrl("OPENAI_BASE_URL", "nope")).toThrow(
      /unset it to use the default/,
    );
    expect(() => assertGatewayUrl("OPENAI_BASE_URL", "http://gw.example")).toThrow(
      /Change the scheme to https:\/\//,
    );
  });

  test("undo without a manifest says what to run", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { undoOnboarding } = await import("../agent-onboard.ts");
    const home = mkdtempSync(join(tmpdir(), "stack-undo-"));
    await expect(undoOnboarding({ home })).rejects.toThrow("`stack onboard --apply`");
  });
});

describe("errmsg round 2", () => {
  test("the Phantom install command fits the platform, and no hint carries a <placeholder> command", () => {
    expect(phantomInstallCommand("install", "darwin")).toBe("brew install ashlrai/phantom/phantom");
    expect(phantomInstallCommand("upgrade", "darwin")).toBe("brew upgrade ashlrai/phantom/phantom");
    // Linux has no Homebrew by default: the script Stack's own installer runs.
    for (const action of ["install", "upgrade"] as const) {
      expect(phantomInstallCommand(action, "linux")).toBe(
        "curl -fsSL https://phm.dev/install.sh | bash",
      );
      // Windows has a download, not a command, so the sentence names the page.
      expect(phantomInstallCommand(action, "win32")).toBeNull();
      const windows = phantomInstallFix(action, "win32");
      expect(windows).toContain("https://github.com/ashlrai/phantom-secrets/releases");
      expect(windows).not.toMatch(/brew|curl/);
      expect(phantomInstallFix(action, "linux")).not.toContain("brew");
    }
    expect(phantomInstallFix("install", "darwin")).toBe(
      "Install Phantom Secrets with `brew install ashlrai/phantom/phantom`",
    );
    // A failed add names its provider at the call site (pipeline.ts), so the
    // code-level hint that could only say `stack add <provider>` is gone.
    expect(fixHintFor("ADD_SERVICE_ROLLED_BACK")).toBeUndefined();
    expect(fixHintFor("ADD_SERVICE_PARTIAL_FAILURE")).toBeUndefined();
    expect(fixHintFor("PHANTOM_TRUSTED_TERMINAL_REQUIRED")).toBeUndefined();
  });
  test("a corrupt onboarding manifest is a StackError naming the file", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { undoOnboarding, manifestPath } = await import("../agent-onboard.ts");
    const home = mkdtempSync(join(tmpdir(), "stack-undo-"));
    mkdirSync(join(home, ".ashlr-stack"), { recursive: true });
    writeFileSync(manifestPath(home), "{not json");
    const err = await undoOnboarding({ home }).catch((e) => e);
    expect(err).toBeInstanceOf(StackError);
    expect(err.code).toBe("ONBOARD_MANIFEST_INVALID");
    expect(err.message).toContain("onboard-manifest.json");
    expect(err.message).toContain("stack onboard --undo");
    expect(err.message).not.toContain("Delete");
  });
  test("malformed model output tells the user what to try", async () => {
    const { parseRecipeDraft } = await import("../ai/inference.ts");
    expect(() => parseRecipeDraft("hello")).toThrow(/larger model/);
  });
});

describe("errmsg round 3 — filesystem errors", () => {
  const errno = (code: string, syscall = "open") =>
    Object.assign(new Error(`${code}: fake ${syscall} failure`), { code });

  test("fsError names the file, the reason, and the chmod fix", async () => {
    const { fsError } = await import("../errors.ts");
    const read = fsError("CONFIG_UNREADABLE", "read", "/p/.stack.toml", errno("EACCES"));
    expect(read).toBeInstanceOf(StackError);
    expect(read.code).toBe("CONFIG_UNREADABLE");
    expect(read.message).toBe(
      "Cannot read /p/.stack.toml: permission denied. Check the file's permissions (`chmod u+r /p/.stack.toml`), then retry.",
    );
    const write = fsError("CONFIG_UNWRITABLE", "write", "/p/.stack.toml", errno("EACCES"));
    expect(write.message).toBe(
      "Cannot write /p/.stack.toml: permission denied. Check that /p is writable (`chmod u+w /p`), then retry.",
    );
  });

  test("fsError's chmod fix names the nearest directory that exists", async () => {
    const { fsError } = await import("../errors.ts");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = mkdtempSync(join(tmpdir(), "stack-fsfix-"));
    try {
      // `.stack/recipes` was never created: `chmod u+w` on it would fail too.
      const target = join(root, ".stack", "recipes", "db.toml");
      expect(fsError("RECIPE_UNWRITABLE", "write", target, errno("EACCES")).message).toBe(
        `Cannot write ${target}: permission denied. Check that ${root} is writable (\`chmod u+w ${root}\`), then retry.`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("fsError translates directory, disk, and read-only filesystem errors", async () => {
    const { fsError } = await import("../errors.ts");
    expect(fsError("SOURCE_FILE_UNREADABLE", "read", "/p/go.mod", errno("EISDIR")).message).toBe(
      "Cannot read /p/go.mod: it is a directory, not a file. Remove or rename it, then retry.",
    );
    expect(
      fsError("REGISTRY_UNWRITABLE", "write", "/p/projects.json", errno("ENOSPC")).message,
    ).toBe("Cannot write /p/projects.json: the disk is full. Free disk space, then retry.");
    expect(fsError("MCP_CONFIG_UNWRITABLE", "write", "/p/.mcp.json", errno("EROFS")).message).toBe(
      "Cannot write /p/.mcp.json: the filesystem is read-only. Run the command in a writable location.",
    );
  });

  test("fsError keeps a semantic code but embeds its own hint", async () => {
    const { fsError } = await import("../errors.ts");
    const err = fsError(
      "ONBOARD_WRITE_FAILED",
      "write",
      "/h/.cursor/mcp.json",
      errno("ENOTDIR"),
      "update the cursor config at /h/.cursor/mcp.json",
    );
    expect(err.code).toBe("ONBOARD_WRITE_FAILED");
    expect(err.message).toContain("Cannot update the cursor config at /h/.cursor/mcp.json:");
    expect(err.message).toContain("a path component is not a directory");
    // hint:false — nothing appended beyond the message's own fix.
    expect(err.message).not.toContain("Fix:");
  });

  test("a config read failure surfaces through readConfig as CONFIG_UNREADABLE", async () => {
    const { mkdtempSync, mkdirSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { readConfig } = await import("../config.ts");
    const dir = mkdtempSync(join(tmpdir(), "stack-cfg-"));
    mkdirSync(join(dir, ".stack.toml"));
    const err = await readConfig(dir).catch((e) => e);
    expect(err).toBeInstanceOf(StackError);
    expect(err.code).toBe("CONFIG_UNREADABLE");
    expect(err.message).toContain(".stack.toml");
    expect(err.message).toContain("directory");
  });

  test("a config write failure surfaces through writeConfig as CONFIG_UNWRITABLE", async () => {
    const { mkdtempSync, mkdirSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { emptyConfig, writeConfig } = await import("../config.ts");
    const dir = mkdtempSync(join(tmpdir(), "stack-cfg-"));
    mkdirSync(join(dir, ".stack.local.toml"));
    const err = await writeConfig(emptyConfig(), dir).catch((e) => e);
    expect(err).toBeInstanceOf(StackError);
    expect(err.code).toBe("CONFIG_UNWRITABLE");
    expect(err.message).toContain(".stack.local.toml");
    expect(err.message).toContain("directory");
  });

  test("an unreadable scanned manifest is named with its fix", async () => {
    const { mkdtempSync, mkdirSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { scanSource } = await import("../detect-source.ts");
    const dir = mkdtempSync(join(tmpdir(), "stack-scan-"));
    mkdirSync(join(dir, "go.mod"));
    const err = await scanSource(dir).catch((e) => e);
    expect(err).toBeInstanceOf(StackError);
    expect(err.code).toBe("SOURCE_FILE_UNREADABLE");
    expect(err.message).toContain("go.mod");
    expect(err.message).toContain("Remove or rename it, then retry.");
  });

  test("a local SLM HTTP failure says what the status means", async () => {
    const { LocalSLMBackend } = await import("../ai/inference.ts");
    const backend = new LocalSLMBackend({
      endpoints: [{ name: "lm-studio", baseUrl: "http://solo/v1", model: "m" }],
      fetchImpl: (async () => new Response("oops", { status: 503 })) as unknown as typeof fetch,
    });
    const err = await backend.infer({ query: "x", catalogContext: "" }).catch((e) => e);
    expect(err.message).toContain("HTTP 503");
    expect(err.message).toContain("the server is failing; check its logs");
  });

  test("onboard --apply on an unwirable client config names client and file", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { applyOnboarding } = await import("../agent-onboard.ts");
    const home = mkdtempSync(join(tmpdir(), "stack-onb-"));
    // `.cursor` as a plain file makes ~/.cursor/mcp.json unwirable
    // (EEXIST on mkdir / ENOTDIR on write — both map to the same fix).
    writeFileSync(join(home, ".cursor"), "not a directory");
    const err = await applyOnboarding({
      home,
      clients: ["cursor"],
      includeUndetected: true,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(StackError);
    expect(err.code).toBe("ONBOARD_WRITE_FAILED");
    expect(err.message).toContain("cursor");
    expect(err.message).toContain("mcp.json");
    expect(err.message).toContain("Remove or rename it, then retry.");
  });
});
