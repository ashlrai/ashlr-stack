import { describe, expect, test } from "bun:test";
import {
  detectProvider,
  groupByProvider,
  mcpForProvider,
  parseEnv,
  toServiceEntry,
} from "../detect.ts";

describe("provider detection", () => {
  test("canonical secret names map to their provider", () => {
    expect(detectProvider("SUPABASE_URL")).toBe("supabase");
    expect(detectProvider("NEXT_PUBLIC_SUPABASE_URL")).toBe("supabase");
    expect(detectProvider("OPENAI_API_KEY")).toBe("openai");
    expect(detectProvider("ANTHROPIC_API_KEY")).toBe("anthropic");
    expect(detectProvider("SENTRY_AUTH_TOKEN")).toBe("sentry");
    expect(detectProvider("SENTRY_DSN")).toBe("sentry");
    expect(detectProvider("GITHUB_TOKEN")).toBe("github");
    expect(detectProvider("AWS_ACCESS_KEY_ID")).toBe("aws");
    // DATABASE_URL is intentionally unattributed — it's generic Postgres
    // convention, used by Supabase, Railway, Render, PlanetScale, etc.
    expect(detectProvider("DATABASE_URL")).toBeUndefined();
    expect(detectProvider("CLOUDFLARE_API_TOKEN")).toBe("cloudflare");
    expect(detectProvider("CF_ACCOUNT_ID")).toBe("cloudflare");
    expect(detectProvider("TURSO_DATABASE_URL")).toBe("turso");
    expect(detectProvider("CONVEX_DEPLOY_KEY")).toBe("convex");
    expect(detectProvider("NEXT_PUBLIC_CONVEX_URL")).toBe("convex");
  });

  test("every provider with detection rules is reachable from its own env names", () => {
    const expected: Record<string, string[]> = {
      neon: ["NEON_API_KEY"],
      vercel: ["VERCEL_TOKEN"],
      railway: ["RAILWAY_TOKEN"],
      fly: ["FLY_API_TOKEN"],
      upstash: ["UPSTASH_MANAGEMENT_TOKEN"],
      xai: ["XAI_API_KEY"],
      deepseek: ["DEEPSEEK_API_KEY"],
      posthog: ["POSTHOG_PERSONAL_API_KEY", "NEXT_PUBLIC_POSTHOG_KEY"],
      linear: ["LINEAR_API_KEY"],
      stripe: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
      resend: ["RESEND_API_KEY"],
      clerk: ["CLERK_SECRET_KEY", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"],
      render: ["RENDER_API_KEY"],
      firebase: ["FIREBASE_SERVICE_ACCOUNT_JSON"],
      replicate: ["REPLICATE_API_TOKEN"],
      braintrust: ["BRAINTRUST_API_KEY"],
      modal: ["MODAL_TOKEN"],
      aws: ["AWS_SECRET_ACCESS_KEY", "AWS_REGION", "AWS_SESSION_TOKEN"],
    };
    for (const [provider, names] of Object.entries(expected)) {
      for (const name of names) expect([name, detectProvider(name)]).toEqual([name, provider]);
    }
  });

  test("only the exact names a provider documents are claimed for scoped families", () => {
    // AWS_PROFILE and TURSO_* extras are not credentials Stack manages.
    expect(detectProvider("AWS_PROFILE")).toBeUndefined();
    expect(detectProvider("TURSO_ORG")).toBeUndefined();
    expect(detectProvider("GITHUB_ACTIONS")).toBeUndefined();
    expect(detectProvider("CONVEX_DEPLOYMENT")).toBeUndefined();
    // Prefix rules need the underscore: a different vendor's name must not match.
    expect(detectProvider("FLYWHEEL_KEY")).toBeUndefined();
    expect(detectProvider("MODALITY")).toBeUndefined();
    // Matching is case-sensitive: env names are upper-case by convention.
    expect(detectProvider("openai_api_key")).toBeUndefined();
  });

  test("a provider's MCP server is reported only for providers that ship one", () => {
    for (const p of ["supabase", "posthog", "sentry", "github", "linear"]) {
      expect(mcpForProvider(p)).toBe(p);
    }
    for (const p of ["openai", "stripe", "vercel", "aws"])
      expect(mcpForProvider(p)).toBeUndefined();
  });

  test("unattributed names return undefined", () => {
    expect(detectProvider("NODE_ENV")).toBeUndefined();
    expect(detectProvider("PORT")).toBeUndefined();
    expect(detectProvider("SOME_RANDOM_VAR")).toBeUndefined();
  });

  test("groupByProvider buckets names into providers", () => {
    const result = groupByProvider([
      "SUPABASE_URL",
      "SUPABASE_ANON_KEY",
      "OPENAI_API_KEY",
      "NODE_ENV",
    ]);
    expect(result.supabase).toEqual(["SUPABASE_URL", "SUPABASE_ANON_KEY"]);
    expect(result.openai).toEqual(["OPENAI_API_KEY"]);
    expect(result.NODE_ENV).toBeUndefined();
  });
});

describe(".env parser", () => {
  test("parses KEY=VALUE pairs", () => {
    const pairs = parseEnv(
      `# comment line
FOO=bar
BAZ = "quoted value"
EMPTY=
# trailing comment
QUOTED='single'`,
    );
    expect(pairs).toEqual([
      { key: "FOO", value: "bar" },
      { key: "BAZ", value: "quoted value" },
      { key: "EMPTY", value: "" },
      { key: "QUOTED", value: "single" },
    ]);
  });

  test("handles CRLF files, '=' inside values and surrounding whitespace", () => {
    expect(parseEnv("A=1\r\n  B  =  two words  \r\nURL=postgres://h/db?a=b&c=d\r\n")).toEqual([
      { key: "A", value: "1" },
      { key: "B", value: "two words" },
      { key: "URL", value: "postgres://h/db?a=b&c=d" },
    ]);
  });

  test("quotes are stripped only when they wrap the whole value", () => {
    expect(parseEnv(`A="x"\nB='y z'\nC=it's\nD="`)).toEqual([
      { key: "A", value: "x" },
      { key: "B", value: "y z" },
      { key: "C", value: "it's" },
      { key: "D", value: '"' },
    ]);
  });

  test("ignores malformed lines", () => {
    expect(parseEnv("not a key\n:colon_line\nlowercase=ok\nOK=ok")).toEqual([
      { key: "lowercase", value: "ok" },
      { key: "OK", value: "ok" },
    ]);
  });
});

describe("service entry building", () => {
  test("mcpForProvider returns the MCP server for providers that have one", () => {
    expect(mcpForProvider("supabase")).toBe("supabase");
    expect(mcpForProvider("sentry")).toBe("sentry");
  });

  test("mcpForProvider is undefined for unknown providers", () => {
    expect(mcpForProvider("no-such-provider")).toBeUndefined();
  });

  test("toServiceEntry records the secrets, attribution and an ISO timestamp", () => {
    const entry = toServiceEntry("supabase", ["SUPABASE_URL", "SUPABASE_ANON_KEY"]);
    expect(entry.provider).toBe("supabase");
    expect(entry.secrets).toEqual(["SUPABASE_URL", "SUPABASE_ANON_KEY"]);
    expect(entry.mcp).toBe("supabase");
    expect(entry.created_by).toBe("stack import");
    expect(new Date(entry.created_at as string).toISOString()).toBe(entry.created_at as string);
  });

  test("toServiceEntry leaves mcp unset for providers without one", () => {
    expect(toServiceEntry("no-such-provider", ["X"]).mcp).toBeUndefined();
  });
});
