import { describe, expect, test } from "bun:test";
import {
  PhantomNotInstalledError,
  ProviderNotFoundError,
  SourceDirectoryNotFoundError,
  StackError,
  fixHintFor,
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
    ["OAUTH_SERVER_ERROR", "callback port"],
    ["RECIPE_NOT_FOUND", ".stack/recipes"],
    ["INVALID_RECIPE", "TOML"],
    ["UNKNOWN_PROVIDER_IN_RECIPE", "`stack providers`"],
    ["PHANTOM_EXEC_FAILED", "`stack doctor`"],
    ["PHANTOM_METADATA_UNAVAILABLE", "brew upgrade ashlrai/phantom/phantom"],
    ["PHANTOM_OUTPUT_UNRECOGNIZED", "brew upgrade ashlrai/phantom/phantom"],
    ["PHANTOM_PROJECT_NOT_INITIALIZED", "`phantom init --empty`"],
    ["PHANTOM_SECRET_VALUE_UNSUPPORTED", "Remove the line breaks"],
    ["PHANTOM_TRUSTED_TERMINAL_REQUIRED", "`phantom reveal <KEY>`"],
    ["RESOURCE_CREDENTIAL_UNCONFIRMED", "`phantom list`"],
    ["CREDENTIAL_EXISTING_UNCONFIRMED", "`stack login <provider>`"],
    ["CREDENTIAL_INPUT_CONFLICT", "one credential source"],
    ["CREDENTIAL_SCOPE_REQUIRED", "--debug"],
    ["CREDENTIAL_SCOPE_CLOSED", "--debug"],
    ["CREDENTIAL_PHASE_CLOSED", "--debug"],
    ["SERVICE_ALREADY_ADDED", "`stack remove <provider>`"],
    ["ADD_SERVICE_PARTIAL_FAILURE", "`stack add <provider>`"],
    ["INVALID_RECIPE_ID", "`stack apply my-recipe`"],
    ["SUPABASE_KEYS_MISSING", "finishes provisioning"],
    ["NEON_CONNECTION_UNAVAILABLE", "finishes provisioning"],
    ["TURSO_DELETE_ID_INVALID", "<org>/<database>"],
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
    expect(new PhantomNotInstalledError().message).toContain("brew install");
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
  test("a rolled-back add says nothing was left and how to retry", () => {
    const e = new StackError("ADD_SERVICE_ROLLED_BACK", "Rolled back Neon.");
    expect(e.message).toContain("Nothing was left behind");
    expect(e.message).toContain("`stack add <provider>`");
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
    expect(err.message).toContain("stack onboard --apply");
  });
  test("malformed model output tells the user what to try", async () => {
    const { parseRecipeDraft } = await import("../ai/inference.ts");
    expect(() => parseRecipeDraft("hello")).toThrow(/larger model/);
  });
});
