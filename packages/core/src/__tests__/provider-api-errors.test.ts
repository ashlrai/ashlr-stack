/**
 * A provider API that answers with a failure status: the message says what
 * was refused, the status, the provider's own short reason, and the fix that
 * fits the status.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { StackError, apiError, fixHintFor } from "../errors.ts";
import { responseReason } from "../http.ts";
import type { ProviderContext } from "../providers/_base.ts";
import neon from "../providers/neon.ts";
import supabase from "../providers/supabase.ts";
import turso from "../providers/turso.ts";

describe("apiError", () => {
  test("401 says the credential was rejected and to log in again", () => {
    const err = apiError("NEON_CREATE_FAILED", "Neon refused to create the project", 401);
    expect(err).toBeInstanceOf(StackError);
    expect(err.code).toBe("NEON_CREATE_FAILED");
    expect(err.message).toBe(
      "Neon refused to create the project (HTTP 401). The stored neon credential was rejected (expired or revoked). Run `stack login neon`, then retry.",
    );
  });

  test("403 says the credential lacks permission, not that it expired", () => {
    const { message } = apiError("SENTRY_API_ERROR", "Sentry refused to list organizations", 403);
    expect(message).toContain(
      "(HTTP 403). The stored sentry credential is not allowed to do this.",
    );
    expect(message).toContain("`stack login sentry`");
  });

  test("402 names the plan limit and carries the provider's reason", () => {
    const { message } = apiError(
      "SUPABASE_CREATE_FAILED",
      "Supabase refused to create the project",
      402,
      "The maximum number of free projects has been reached",
    );
    expect(message).toBe(
      "Supabase refused to create the project (HTTP 402: The maximum number of free projects has been reached). The supabase account has reached a plan or billing limit. Free a slot or upgrade in the supabase dashboard, then retry.",
    );
  });

  test("429 says to wait", () => {
    expect(apiError("TURSO_TOKEN_FAILED", "x", 429).message).toBe(
      "x (HTTP 429). turso is rate limiting requests. Wait a minute, then retry.",
    );
  });

  test("a 5xx on create warns that the resource may exist before a retry", () => {
    const { message } = apiError("VERCEL_CREATE_FAILED", "x", 503);
    expect(message).toContain("vercel had a server error, so this is not your setup.");
    expect(message).toContain("Check the vercel dashboard first");
    // A read has nothing to duplicate.
    expect(apiError("VERCEL_API_ERROR", "x", 503).message).not.toContain("dashboard first");
  });

  test("a failed delete always says the local config was kept", () => {
    for (const status of [401, 403, 429, 500, 410]) {
      expect(apiError("NEON_DELETE_FAILED", "x", status).message).toContain(
        "Stack kept your local config",
      );
    }
  });

  test("a status that explains nothing falls back to the code's hint, once", () => {
    const { message } = apiError("TURSO_CREATE_FAILED", "x", 400, "bad name");
    expect(message).toBe(`x (HTTP 400: bad name). ${fixHintFor("TURSO_CREATE_FAILED")}`);
    expect(apiError("SOMETHING_ELSE", "x", 400).message).toBe("x (HTTP 400).");
  });
});

describe("responseReason", () => {
  const reason = (body: string) => responseReason(new Response(body, { status: 400 }));

  test("reads the message field of the common JSON error shapes", async () => {
    expect(await reason('{"message":"Project limit reached."}')).toBe("Project limit reached");
    expect(await reason('{"error":"database name taken"}')).toBe("database name taken");
    expect(await reason('{"error":{"code":"x","message":"forbidden"}}')).toBe("forbidden");
    expect(await reason('{"detail":"Invalid token"}')).toBe("Invalid token");
  });

  test("keeps the first line of a plain-text body", async () => {
    expect(await reason("rate limited\nretry later")).toBe("rate limited");
  });

  test("returns nothing for an empty body, an HTML page or JSON without a message", async () => {
    expect(await reason("")).toBeUndefined();
    expect(await reason("<html><body>502 Bad Gateway</body></html>")).toBeUndefined();
    expect(await reason('{"db_pass":"echoed-request-field"}')).toBeUndefined();
    expect(await reason("[1,2]")).toBeUndefined();
  });

  test("is bounded to 200 characters on one line", async () => {
    const out = await reason(JSON.stringify({ message: `a\n${"b".repeat(500)}` }));
    expect(out?.length).toBe(200);
    expect(out).not.toContain("\n");
    expect(out?.endsWith("…")).toBe(true);
  });
});

describe("providers report a refused API call with the status-specific fix", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const ctx: ProviderContext = { cwd: process.cwd(), interactive: false, log: () => {} };
  const auth = { token: "synthetic-token", identity: {} };
  const respond = (handler: (url: string, method: string) => Response | undefined) => {
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const res = handler(String(url), init?.method ?? "GET");
      if (!res) throw new Error(`unexpected fetch ${String(url)}`);
      return res;
    }) as unknown as typeof fetch;
  };
  const rejection = (p: Promise<unknown>) =>
    p.then(
      () => {
        throw new Error("expected a rejection");
      },
      (err: StackError) => err,
    );

  test("supabase create at the free-project limit", async () => {
    respond((url, method) =>
      url.endsWith("/v1/organizations")
        ? Response.json([{ id: "o", name: "x" }])
        : method === "POST"
          ? Response.json({ message: "Free project limit reached" }, { status: 402 })
          : undefined,
    );
    const err = await rejection(supabase.provision(ctx, auth, {}));
    expect(err.code).toBe("SUPABASE_CREATE_FAILED");
    expect(err.message).toStartWith(
      "Supabase refused to create the project (HTTP 402: Free project limit reached). The supabase account has reached a plan or billing limit.",
    );
    expect(err.message).not.toContain("{");
  });

  test("supabase org listing with an expired token", async () => {
    respond(() => Response.json({ message: "Unauthorized" }, { status: 401 }));
    const err = await rejection(supabase.provision(ctx, auth, {}));
    expect(err.code).toBe("SUPABASE_ORGS_FAILED");
    expect(err.message).toBe(
      "Supabase refused to list your organizations (HTTP 401: Unauthorized). The stored supabase credential was rejected (expired or revoked). Run `stack login supabase`, then retry.",
    );
  });

  test("neon create with a token that lacks permission", async () => {
    respond(() => Response.json({ message: "not allowed" }, { status: 403 }));
    const err = await rejection(neon.provision(ctx, auth, {}));
    expect(err.code).toBe("NEON_CREATE_FAILED");
    expect(err.message).toStartWith(
      "Neon refused to create the project (HTTP 403: not allowed). The stored neon credential is not allowed to do this.",
    );
  });

  test("turso create names the database and keeps the generic hint for a 400", async () => {
    respond((_url, method) =>
      method === "GET"
        ? Response.json([{ slug: "my-org", name: "My Org" }])
        : new Response('{"error":"invalid group"}', { status: 400 }),
    );
    const err = await rejection(turso.provision(ctx, auth, {}));
    expect(err.code).toBe("TURSO_CREATE_FAILED");
    expect(err.message).toMatch(
      /^Turso refused to create database stack-[a-z0-9]+ \(HTTP 400: invalid group\)\. /,
    );
    expect(err.message).toContain("`stack add turso`");
  });

  test("turso token mint names the database", async () => {
    respond(() => new Response("", { status: 500 }));
    const err = await rejection(
      turso.materialize(
        ctx,
        { id: "my-org/db1", displayName: "db1", meta: { hostname: "db1-my-org.turso.io" } },
        auth,
      ),
    );
    expect(err.code).toBe("TURSO_TOKEN_FAILED");
    expect(err.message).toBe(
      "Turso refused to issue an access token for database db1 (HTTP 500). turso had a server error, so this is not your setup. Wait a few minutes, then retry.",
    );
  });

  test("turso with a token that sees no organization", async () => {
    respond(() => Response.json([]));
    const err = await rejection(turso.provision(ctx, auth, {}));
    expect(err.code).toBe("TURSO_NO_ORGS");
    expect(err.message).toStartWith("The Turso token cannot see any organization. ");
    expect(err.message).toContain("`stack login turso`");
  });
});
