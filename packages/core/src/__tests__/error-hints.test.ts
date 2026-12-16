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
