/**
 * runPkceFlow behaviour: the public contract Supabase login relies on.
 *
 * Each test drives the real loopback server the way a browser would (by
 * requesting the redirect URI it was handed) and stubs only the provider's
 * token endpoint. Nothing opens a browser: `openUrl` receives the authorize URL.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { get as httpGet } from "node:http";
import { StackError } from "../errors.ts";
import { type PkceFlowOptions, runPkceFlow } from "../oauth.ts";

const TOKEN_URL = "https://auth.example.test/oauth/token";
let realFetch: typeof fetch;

interface TokenCall {
  url: string;
  method?: string;
  contentType?: string;
  form: URLSearchParams;
}

let tokenCalls: TokenCall[];
let tokenReply: () => Response;
let logSpy: ReturnType<typeof spyOn>;

beforeEach(() => {
  realFetch = globalThis.fetch;
  tokenCalls = [];
  tokenReply = () =>
    Response.json({ access_token: "synthetic-access", token_type: "bearer", expires_in: 3600 });
  // Only the token endpoint is stubbed; loopback callback requests go to the real server.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url !== TOKEN_URL) return realFetch(input, init);
    const headers = new Headers(init?.headers);
    tokenCalls.push({
      url,
      method: init?.method,
      contentType: headers.get("content-type") ?? undefined,
      form: new URLSearchParams(String(init?.body)),
    });
    return tokenReply();
  }) as typeof fetch;
  logSpy = spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  globalThis.fetch = realFetch;
  logSpy.mockRestore();
});

/** Start a flow and wait until it hands out its authorize URL. */
async function start(overrides: Partial<PkceFlowOptions> = {}) {
  let opened!: (url: URL) => void;
  const authorize = new Promise<URL>((resolve) => {
    opened = resolve;
  });
  const flow = runPkceFlow({
    providerName: "Example",
    clientId: "client-123",
    authUrl: "https://auth.example.test/oauth/authorize",
    tokenUrl: TOKEN_URL,
    timeoutMs: 10_000,
    openUrl: (url) => opened(new URL(url)),
    ...overrides,
  });
  // Surface an early rejection (e.g. bind failure) instead of hanging on `authorize`.
  const url = await Promise.race([authorize, flow.then(() => never())]);
  const redirect = new URL(url.searchParams.get("redirect_uri") ?? "");
  const state = url.searchParams.get("state") ?? "";
  /** Simulate the browser landing on the redirect URI with `params`. */
  const callback = (params: Record<string, string>, path = redirect.pathname) => {
    const target = new URL(path, redirect);
    for (const [k, v] of Object.entries(params)) target.searchParams.set(k, v);
    // Use a non-pooled node:http request so Bun 1.2.0's fetch keep-alive pool
    // cannot hang or reuse stale sockets across back-to-back port 8787 servers.
    return new Promise<Response>((resolve, reject) => {
      const req = httpGet(target, { agent: false, headers: { connection: "close" } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () =>
          resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 500 })),
        );
      });
      req.on("error", reject);
    });
  };
  return { flow, url, redirect, state, callback };
}

function never(): never {
  throw new Error("flow settled before opening the browser");
}

async function rejection(p: Promise<unknown>): Promise<StackError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(StackError);
    return err as StackError;
  }
  throw new Error("expected the flow to reject");
}

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("runPkceFlow", () => {
  test("sends a loopback S256 authorize request and exchanges the code with the matching verifier", async () => {
    const { flow, url, redirect, state, callback } = await start({
      scope: "all",
      extraAuthParams: { prompt: "consent", code_challenge_method: "plain" },
    });

    expect(url.origin + url.pathname).toBe("https://auth.example.test/oauth/authorize");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe("all");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(redirect.hostname).toBe("127.0.0.1");
    expect(redirect.pathname).toBe("/callback");
    expect(state.length).toBeGreaterThanOrEqual(16);

    const page = await callback({ code: "auth-code", state });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Sign-in complete");

    const token = await flow;
    expect(token.access_token).toBe("synthetic-access");
    expect(token.expires_in).toBe(3600);

    expect(tokenCalls).toHaveLength(1);
    const [call] = tokenCalls;
    expect(call.method).toBe("POST");
    expect(call.contentType).toBe("application/x-www-form-urlencoded");
    expect(call.form.get("grant_type")).toBe("authorization_code");
    expect(call.form.get("code")).toBe("auth-code");
    expect(call.form.get("client_id")).toBe("client-123");
    expect(call.form.get("redirect_uri")).toBe(redirect.toString());
    // The verifier sent at exchange time must hash to the challenge sent at authorize time.
    const verifier = call.form.get("code_verifier") ?? "";
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(base64url(createHash("sha256").update(verifier).digest())).toBe(
      url.searchParams.get("code_challenge") ?? "",
    );
  });

  test("omits scope when none is requested and uses a fresh state per flow", async () => {
    const first = await start();
    expect(first.url.searchParams.has("scope")).toBe(false);
    await first.callback({ code: "c1", state: first.state });
    await first.flow;

    const second = await start();
    expect(second.state).not.toBe(first.state);
    expect(second.url.searchParams.get("code_challenge")).not.toBe(
      first.url.searchParams.get("code_challenge"),
    );
    await second.callback({ code: "c2", state: second.state });
    await second.flow;
  });

  test("ignores requests to other paths and still completes on the real callback", async () => {
    const { flow, state, callback } = await start();
    const stray = await callback({ code: "x", state }, "/favicon.ico");
    expect(stray.status).toBe(404);

    await callback({ code: "auth-code", state });
    expect((await flow).access_token).toBe("synthetic-access");
  });

  test("ignores stale callbacks and completes only the current sign-in", async () => {
    const { flow, state, callback } = await start();
    expect((await callback({ code: "old-code", state: "previous-flow" })).status).toBe(400);
    expect((await callback({ error: "access_denied" })).status).toBe(400);
    expect(tokenCalls).toHaveLength(0);
    await callback({ code: "current-code", state });
    expect((await flow).access_token).toBe("synthetic-access");
    expect(tokenCalls.map((call) => call.form.get("code"))).toEqual(["current-code"]);
  });

  test("rejects a callback with no code", async () => {
    const { flow, state, callback } = await start();
    const outcome = rejection(flow);
    expect((await callback({ state })).status).toBe(400);
    const err = await outcome;
    expect(err.code).toBe("OAUTH_STATE_MISMATCH");
    expect(err.message).toContain(
      "came back without an authorization code, so nothing was stored.",
    );
    expect(err.message).toContain("run the command again");
    expect(tokenCalls).toHaveLength(0);
  });

  test("reports a provider-side denial", async () => {
    const { flow, state, callback } = await start();
    const outcome = rejection(flow);
    const page = await callback({ error: "access_denied", state });
    expect(page.status).toBe(400);
    expect(await page.text()).toContain("Sign-in failed");
    const err = await outcome;
    expect(err.code).toBe("OAUTH_DENIED");
    expect(err.message).toContain("access_denied");
  });

  test("keeps provider-supplied denial details out of the page and CLI error", async () => {
    const { flow, state, callback } = await start();
    const outcome = rejection(flow);
    const detail = "provider-private-diagnostic";
    const page = await callback({ error: detail, state });
    expect(page.status).toBe(400);
    expect(await page.text()).not.toContain(detail);
    const err = await outcome;
    expect(err.code).toBe("OAUTH_DENIED");
    expect(err.message).not.toContain(detail);
    expect(tokenCalls).toHaveLength(0);
  });

  test("surfaces a token endpoint rejection with its status", async () => {
    tokenReply = () => new Response("provider-private-diagnostic", { status: 400 });
    const { flow, state, callback } = await start();
    const outcome = rejection(flow);
    await callback({ code: "auth-code", state });
    const err = await outcome;
    expect(err.code).toBe("OAUTH_TOKEN_EXCHANGE_FAILED");
    expect(err.message).toContain("400");
    expect(err.message).not.toContain("provider-private-diagnostic");
  });

  test("rejects a 2xx token response that carries no access_token", async () => {
    tokenReply = () => Response.json({ error: "pending" });
    const { flow, state, callback } = await start();
    const outcome = rejection(flow);
    await callback({ code: "auth-code", state });
    expect((await outcome).code).toBe("OAUTH_TOKEN_EXCHANGE_FAILED");
  });

  test("rejects a 2xx token response that is not JSON", async () => {
    tokenReply = () => new Response("<html>ok</html>", { status: 200 });
    const { flow, state, callback } = await start();
    const outcome = rejection(flow);
    await callback({ code: "auth-code", state });
    expect((await outcome).code).toBe("OAUTH_TOKEN_EXCHANGE_FAILED");
  });

  test("times out when the browser never returns", async () => {
    const { flow } = await start({ timeoutMs: 50 });
    const err = await rejection(flow);
    expect(err.code).toBe("OAUTH_TIMEOUT");
    expect(tokenCalls).toHaveLength(0);
  });

  test("starts the timeout only after the callback listener is bound", async () => {
    // Even with a 0ms timeout, listening completes and openUrl receives the
    // authorize URL before the timeout fires (no bind-vs-timeout race).
    const { flow, redirect } = await start({ timeoutMs: 0 });
    expect(redirect.hostname).toBe("127.0.0.1");
    expect(Number(redirect.port)).toBeGreaterThan(0);
    const err = await rejection(flow);
    expect(err.code).toBe("OAUTH_TIMEOUT");
    expect(tokenCalls).toHaveLength(0);
  });

  test("keeps the manual sign-in link usable when a browser opener throws", async () => {
    const outcome = rejection(
      runPkceFlow({
        providerName: "Example",
        clientId: "client-123",
        authUrl: "https://auth.example.test/oauth/authorize",
        tokenUrl: TOKEN_URL,
        timeoutMs: 50,
        openUrl: () => {
          throw new Error("browser unavailable");
        },
      }),
    );
    expect((await outcome).code).toBe("OAUTH_TIMEOUT");
    expect(tokenCalls).toHaveLength(0);
  });
});
