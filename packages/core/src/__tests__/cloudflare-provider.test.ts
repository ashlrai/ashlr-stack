import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ProviderContext } from "../providers/_base.ts";
import cloudflare from "../providers/cloudflare.ts";
import { type Harness, setupFakePhantom } from "./_harness.ts";

describe("cloudflare provider (mocked fetch)", () => {
  let h: Harness;
  let realFetch: typeof fetch;

  beforeEach(() => {
    // Provider logic after a token is read; real Phantom 0.7.9 refuses headless reveal.
    h = setupFakePhantom({}, { legacyHeadlessReveal: true });
    realFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    h.cleanup();
  });

  test("a token that sees no account says so and how to replace it", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ result: [] }), { status: 200 })) as unknown as typeof fetch;
    const ctx: ProviderContext = { cwd: process.cwd(), interactive: false, log: () => {} };
    const err = await cloudflare
      .provision(ctx, { token: "cf-fake-token", identity: {} }, {})
      .catch((e: Error) => e);
    expect(err).toMatchObject({ code: "CLOUDFLARE_NO_ACCOUNT" });
    expect((err as Error).message).toStartWith("The Cloudflare token cannot see any account. ");
    expect((err as Error).message).toContain("`stack login cloudflare`");
  });

  test("provision → materialize writes CLOUDFLARE_API_TOKEN + ACCOUNT_ID", async () => {
    const token = "cf-fake-token";
    const accounts = [{ id: "acc-123", name: "Main" }];

    globalThis.fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith("/user/tokens/verify")) {
        return new Response(JSON.stringify({ result: { id: "tok1", status: "active" } }), {
          status: 200,
        });
      }
      if (u.endsWith("/accounts")) {
        return new Response(JSON.stringify({ result: accounts }), { status: 200 });
      }
      throw new Error(`unexpected ${u}`);
    }) as unknown as typeof fetch;

    const ctx: ProviderContext = { cwd: process.cwd(), interactive: false, log: () => {} };
    const auth = { token, identity: { token_id: "tok1" } };
    const resource = await cloudflare.provision(ctx, auth, {});
    expect(resource.id).toBe("acc-123");

    const materialized = await cloudflare.materialize(ctx, resource, auth);
    expect(materialized.secrets.CLOUDFLARE_API_TOKEN).toBe(token);
    expect(materialized.secrets.CLOUDFLARE_ACCOUNT_ID).toBe("acc-123");
  });

  test("healthcheck pings /user/tokens/verify with the stored token", async () => {
    const { addSecret } = await import("../phantom.ts");
    await addSecret("CLOUDFLARE_API_TOKEN", "cf-cached");

    let seenAuth = "";
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      if (headers?.Authorization) seenAuth = headers.Authorization;
      if (String(url).endsWith("/user/tokens/verify")) {
        return new Response(JSON.stringify({ result: { id: "tok1", status: "active" } }), {
          status: 200,
        });
      }
      throw new Error(`unexpected ${url}`);
    }) as unknown as typeof fetch;

    const ctx: ProviderContext = { cwd: process.cwd(), interactive: false, log: () => {} };
    const status = await cloudflare.healthcheck!(ctx, {
      provider: "cloudflare",
      secrets: ["CLOUDFLARE_API_TOKEN"],
      created_at: new Date().toISOString(),
    });
    expect(status.kind).toBe("ok");
    expect(seenAuth).toBe("Bearer cf-cached");
  });

  test("an empty 204 verification response does not verify a cached token", async () => {
    const { addSecret } = await import("../phantom.ts");
    await addSecret("CLOUDFLARE_API_TOKEN", "cf-cached");

    let requests = 0;
    globalThis.fetch = (async (url: string | URL | Request) => {
      expect(String(url)).toBe("https://api.cloudflare.com/client/v4/user/tokens/verify");
      requests++;
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    const ctx: ProviderContext = { cwd: process.cwd(), interactive: false, log: () => {} };
    expect(
      await cloudflare.healthcheck!(ctx, {
        provider: "cloudflare",
        secrets: ["CLOUDFLARE_API_TOKEN"],
        created_at: new Date().toISOString(),
      }),
    ).toEqual({
      kind: "error",
      detail:
        "token did not verify: cloudflare rejected it, or could not be reached. Retry when online; if it was revoked, run `phantom remove CLOUDFLARE_API_TOKEN` in your terminal, then `stack login cloudflare`.",
    });
    await expect(cloudflare.login(ctx)).rejects.toMatchObject({ code: "CLOUDFLARE_AUTH_REQUIRED" });
    expect(requests).toBe(2);
  });
});
