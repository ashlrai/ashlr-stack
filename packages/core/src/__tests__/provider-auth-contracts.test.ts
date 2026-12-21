import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ProviderContext } from "../providers/_base.ts";
import aws from "../providers/aws.ts";
import github from "../providers/github.ts";
import neon from "../providers/neon.ts";
import turso from "../providers/turso.ts";
import { type Harness, readVault, setupFakePhantom } from "./_harness.ts";

/**
 * Behavior contracts for the sign-in, health and teardown paths of the neon,
 * github, turso and aws providers: what a user sees when a key is missing, wrong,
 * cached or revoked. Only 401/404 responses are mocked so the retry helper
 * never sleeps.
 */

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

let h: Harness;
let realFetch: typeof fetch;
let requests: Array<{ url: string; method: string; headers: Record<string, string> }>;

function mockFetch(handler: Handler): void {
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    requests.push({
      url: u,
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string> | undefined) },
    });
    return handler(u, init);
  }) as unknown as typeof fetch;
}

function ctx(over: Partial<ProviderContext> = {}): ProviderContext {
  return { cwd: process.cwd(), interactive: false, log: () => {}, ...over };
}

const entry = (provider: string, resource_id?: string) => ({
  provider,
  secrets: [],
  created_at: new Date().toISOString(),
  ...(resource_id ? { resource_id } : {}),
});

const savedClientId = process.env.GITHUB_STACK_CLIENT_ID;

beforeEach(() => {
  h = setupFakePhantom({}, { legacyHeadlessReveal: true });
  realFetch = globalThis.fetch;
  requests = [];
  process.env.GITHUB_STACK_CLIENT_ID = "";
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (savedClientId === undefined) Reflect.deleteProperty(process.env, "GITHUB_STACK_CLIENT_ID");
  else process.env.GITHUB_STACK_CLIENT_ID = savedClientId;
  h.cleanup();
});

describe("neon", () => {
  test("login without a vault key refuses a headless session", async () => {
    mockFetch(() => new Response("{}", { status: 200 }));
    await expect(neon.login(ctx())).rejects.toMatchObject({ code: "NEON_AUTH_REQUIRED" });
    expect(requests).toHaveLength(0);
  });

  test("login rejects a pasted key that Neon refuses and stores nothing", async () => {
    mockFetch(() => new Response("no", { status: 401 }));
    const c = ctx({ interactive: true, prompt: async () => "neon-bad" });
    await expect(neon.login(c)).rejects.toMatchObject({ code: "NEON_AUTH_INVALID" });
    expect(await readVault(h.dir)).toEqual({});
  });

  test("login accepts a valid pasted key, sends it as a bearer token, and stores it", async () => {
    mockFetch(() => new Response(JSON.stringify({ login: "me", id: 7 }), { status: 200 }));
    const c = ctx({ interactive: true, prompt: async () => "neon-good" });
    const auth = await neon.login(c);
    expect(auth.token).toBe("neon-good");
    // Only string fields survive into the identity.
    expect(auth.identity).toEqual({ login: "me" });
    expect(requests[0]?.url).toBe("https://console.neon.tech/api/v2/users/me");
    expect(requests[0]?.headers.Authorization).toBe("Bearer neon-good");
    expect((await readVault(h.dir)).NEON_API_KEY).toBe("neon-good");
  });

  test("login reuses a cached key that still validates without prompting", async () => {
    h.cleanup();
    h = setupFakePhantom({ NEON_API_KEY: "neon-cached" }, { legacyHeadlessReveal: true });
    mockFetch(() => new Response(JSON.stringify({ login: "me" }), { status: 200 }));
    const auth = await neon.login(ctx());
    expect(auth.token).toBe("neon-cached");
  });

  test("a revoked cached key is re-prompted, but the vault never silently replaces the stored name", async () => {
    h.cleanup();
    h = setupFakePhantom({ NEON_API_KEY: "neon-revoked" }, { legacyHeadlessReveal: true });
    const logs: string[] = [];
    mockFetch((_u, init) => {
      const bearer = (init?.headers as Record<string, string>).Authorization;
      return bearer === "Bearer neon-fresh"
        ? new Response(JSON.stringify({ login: "me" }), { status: 200 })
        : new Response("no", { status: 401 });
    });
    await expect(
      neon.login(
        ctx({
          interactive: true,
          prompt: async () => "neon-fresh",
          log: (e) => logs.push(e.msg),
        }),
      ),
    ).rejects.toMatchObject({ code: "PHANTOM_SECRET_EXISTS" });
    expect(logs.join("\n")).toContain("Cached Neon key invalid");
    expect(requests.map((r) => r.headers.Authorization)).toEqual([
      "Bearer neon-revoked",
      "Bearer neon-fresh",
    ]);
    expect((await readVault(h.dir)).NEON_API_KEY).toBe("neon-revoked");
  });

  test("provision attaches to an existing project and errors when it is gone", async () => {
    const auth = { token: "t", identity: {} };
    mockFetch((u) =>
      u.endsWith("/projects/p-1")
        ? new Response(
            JSON.stringify({ project: { id: "p-1", name: "mine", region_id: "aws-eu-central-1" } }),
          )
        : new Response("missing", { status: 404 }),
    );
    expect(await neon.provision(ctx(), auth, { existingResourceId: "p-1" })).toEqual({
      id: "p-1",
      displayName: "mine",
      region: "aws-eu-central-1",
    });
    await expect(neon.provision(ctx(), auth, { existingResourceId: "gone" })).rejects.toMatchObject(
      { code: "NEON_PROJECT_NOT_FOUND" },
    );
    // Attaching must never create anything.
    expect(requests.every((r) => r.method === "GET")).toBe(true);
  });

  test("provision honors a region hint and surfaces creation failures", async () => {
    mockFetch((_u, init) => {
      if (init?.method === "POST") return new Response("quota", { status: 403 });
      return new Response("{}");
    });
    await expect(
      neon.provision(ctx(), { token: "t", identity: {} }, { hints: { region: "aws-eu-west-1" } }),
    ).rejects.toMatchObject({ code: "NEON_CREATE_FAILED" });
    const post = requests.find((r) => r.method === "POST");
    expect(post).toBeDefined();
  });

  test("materialize fails clearly when Neon returns no connection string", async () => {
    mockFetch(() => new Response("{}", { status: 200 }));
    await expect(
      neon.materialize(ctx(), { id: "p-1", displayName: "x" }, { token: "t", identity: {} }),
    ).rejects.toMatchObject({ code: "NEON_CONNECTION_UNAVAILABLE" });
  });

  test("healthcheck distinguishes missing key, missing resource id, gone and healthy", async () => {
    const e = entry("neon", "p-1");
    expect(await neon.healthcheck?.(ctx(), e)).toEqual({
      kind: "error",
      detail: "NEON_API_KEY missing from vault",
    });

    h.cleanup();
    h = setupFakePhantom({ NEON_API_KEY: "k" }, { legacyHeadlessReveal: true });
    expect(await neon.healthcheck?.(ctx(), entry("neon"))).toEqual({
      kind: "warn",
      detail: "no resource_id",
    });

    mockFetch(() => new Response("gone", { status: 404 }));
    expect(await neon.healthcheck?.(ctx(), e)).toEqual({
      kind: "error",
      detail: "project not found",
    });

    mockFetch(
      () => new Response(JSON.stringify({ project: { id: "p-1", name: "n", region_id: "r" } })),
    );
    expect((await neon.healthcheck?.(ctx(), e))?.kind).toBe("ok");
  });

  test("dashboardUrl deep-links the project when known", () => {
    expect(neon.dashboardUrl?.(entry("neon", "p-1"))).toBe(
      "https://console.neon.tech/app/projects/p-1",
    );
    expect(neon.dashboardUrl?.(entry("neon"))).toBe("https://console.neon.tech");
  });

  test("deprovision treats 404 as done and reports failures without leaking the response body", async () => {
    const auth = { token: "secret-token-value", identity: {} };
    mockFetch(() => new Response("", { status: 404 }));
    await neon.deprovision?.(ctx(), auth, "p-1");
    expect(requests[0]).toMatchObject({
      method: "DELETE",
      url: "https://console.neon.tech/api/v2/projects/p-1",
    });

    mockFetch(() => new Response("body mentions secret-token-value", { status: 403 }));
    const err = await neon.deprovision?.(ctx(), auth, "p-1").catch((e: Error) => e);
    expect(err).toMatchObject({ code: "NEON_DELETE_FAILED" });
    expect(String((err as Error).message)).toContain("403");
    expect(String((err as Error).message)).not.toContain("secret-token-value");

    globalThis.fetch = (async () => {
      throw new Error("connect failed with secret-token-value");
    }) as unknown as typeof fetch;
    const net = await neon.deprovision?.(ctx(), auth, "p-1").catch((e: Error) => e);
    expect(net).toMatchObject({ code: "NEON_DELETE_UNCONFIRMED" });
    expect(String((net as Error).message)).not.toContain("secret-token-value");
  });
});

describe("github", () => {
  test("headless login with no client id and no cached token asks for configuration", async () => {
    await expect(github.login(ctx())).rejects.toMatchObject({ code: "GITHUB_AUTH_REQUIRED" });
  });

  test("PAT fallback validates the token, stores it, and returns the stringified identity", async () => {
    mockFetch(() => new Response(JSON.stringify({ login: "mason", id: 42, site_admin: false })));
    const auth = await github.login(ctx({ interactive: true, prompt: async () => "ghp_ok" }));
    expect(auth.identity).toEqual({ login: "mason", id: "42" });
    expect(requests[0]?.headers.Authorization).toBe("Bearer ghp_ok");
    expect((await readVault(h.dir)).GITHUB_TOKEN).toBe("ghp_ok");
  });

  test("PAT fallback rejects a bad token and stores nothing", async () => {
    mockFetch(() => new Response("bad credentials", { status: 401 }));
    await expect(
      github.login(ctx({ interactive: true, prompt: async () => "ghp_bad" })),
    ).rejects.toMatchObject({ code: "GITHUB_AUTH_INVALID" });
    expect(await readVault(h.dir)).toEqual({});
  });

  test("device flow waits through authorization_pending and slow_down, then returns the token", async () => {
    process.env.GITHUB_STACK_CLIENT_ID = "client-123";
    const polls = ["authorization_pending", "slow_down", "ok"];
    const logs: string[] = [];
    mockFetch((u) => {
      if (u.endsWith("/login/device/code")) {
        return new Response(
          JSON.stringify({
            device_code: "dc",
            user_code: "ABCD-1234",
            verification_uri: "https://github.com/login/device",
            interval: 0,
            expires_in: 60,
          }),
        );
      }
      if (u.endsWith("/login/oauth/access_token")) {
        const step = polls.shift();
        return new Response(
          JSON.stringify(step === "ok" ? { access_token: "gho_dev" } : { error: step }),
        );
      }
      return new Response(JSON.stringify({ login: "mason" }));
    });
    const auth = await github.login(ctx({ log: (e) => logs.push(e.msg) }));
    expect(auth.token).toBe("gho_dev");
    // The user is told where to go and which code to type.
    expect(logs.join("\n")).toContain("ABCD-1234");
    expect(logs.join("\n")).toContain("https://github.com/login/device");
    expect((await readVault(h.dir)).GITHUB_TOKEN).toBe("gho_dev");
  }, 15_000);

  test("device flow surfaces a denied authorization and a failed start", async () => {
    process.env.GITHUB_STACK_CLIENT_ID = "client-123";
    let pollResponse: { error: string; access_token?: string } = { error: "access_denied" };
    let pollStatus = 200;
    mockFetch((u) =>
      u.endsWith("/login/device/code")
        ? new Response(
            JSON.stringify({
              device_code: "dc",
              user_code: "U",
              verification_uri: "https://github.com/login/device",
              interval: 0,
              expires_in: 60,
            }),
          )
        : new Response(JSON.stringify(pollResponse), { status: pollStatus }),
    );
    await expect(github.login(ctx())).rejects.toMatchObject({
      code: "GITHUB_DEVICE_FAILED",
      message: expect.stringContaining("denied in the browser"),
    });

    pollStatus = 403;
    pollResponse = { error: "private fixture detail", access_token: "placeholder" };
    const denied = github.login(ctx());
    await expect(denied).rejects.toMatchObject({ code: "GITHUB_DEVICE_FAILED" });
    await expect(denied).rejects.not.toThrow("private fixture detail");

    mockFetch(() => new Response("nope", { status: 404 }));
    await expect(github.login(ctx())).rejects.toMatchObject({
      code: "GITHUB_DEVICE_START_FAILED",
    });
  });

  test("device flow rejects a token GitHub then refuses on /user", async () => {
    process.env.GITHUB_STACK_CLIENT_ID = "client-123";
    mockFetch((u) => {
      if (u.endsWith("/login/device/code"))
        return new Response(
          JSON.stringify({
            device_code: "dc",
            user_code: "U",
            verification_uri: "https://github.com/login/device",
            interval: 0,
            expires_in: 60,
          }),
        );
      if (u.endsWith("/login/oauth/access_token"))
        return new Response(JSON.stringify({ access_token: "gho_x" }));
      return new Response("no", { status: 401 });
    });
    await expect(github.login(ctx())).rejects.toMatchObject({ code: "GITHUB_AUTH_INVALID" });
    expect(await readVault(h.dir)).toEqual({});
  });

  test("login reuses a cached token that still validates, without prompting or a device flow", async () => {
    process.env.GITHUB_STACK_CLIENT_ID = "client-123";
    h.cleanup();
    h = setupFakePhantom({ GITHUB_TOKEN: "ghp_cached" }, { legacyHeadlessReveal: true });
    mockFetch(() => new Response(JSON.stringify({ login: "mason", id: 42 })));
    const auth = await github.login(
      ctx({
        interactive: true,
        prompt: async () => {
          throw new Error("a valid cached token must not prompt");
        },
      }),
    );
    expect(auth).toEqual({ token: "ghp_cached", identity: { login: "mason", id: "42" } });
    expect(requests.map((r) => r.url)).toEqual(["https://api.github.com/user"]);
    expect(h.callsTo("add")).toEqual([]);
  });

  test("a revoked cached token warns, then re-asks, and the vault keeps the stored name", async () => {
    h.cleanup();
    h = setupFakePhantom({ GITHUB_TOKEN: "ghp_revoked" }, { legacyHeadlessReveal: true });
    const logs: string[] = [];
    mockFetch((_u, init) =>
      (init?.headers as Record<string, string>).Authorization === "Bearer ghp_fresh"
        ? new Response(JSON.stringify({ login: "mason" }))
        : new Response("bad credentials", { status: 401 }),
    );
    await expect(
      github.login(
        ctx({ interactive: true, prompt: async () => "ghp_fresh", log: (e) => logs.push(e.msg) }),
      ),
    ).rejects.toMatchObject({ code: "PHANTOM_SECRET_EXISTS" });
    expect(logs.join("\n")).toContain("Cached GitHub token invalid; re-authenticating.");
    expect(requests.map((r) => r.headers.Authorization)).toEqual([
      "Bearer ghp_revoked",
      "Bearer ghp_fresh",
    ]);
    expect((await readVault(h.dir)).GITHUB_TOKEN).toBe("ghp_revoked");
  });

  test("a device code that expires before approval times out and stores nothing", async () => {
    process.env.GITHUB_STACK_CLIENT_ID = "client-123";
    mockFetch((u) =>
      u.endsWith("/login/device/code")
        ? new Response(
            JSON.stringify({
              device_code: "dc",
              user_code: "U",
              verification_uri: "https://github.com/login/device",
              interval: 0,
              expires_in: 0,
            }),
          )
        : new Response(JSON.stringify({ access_token: "gho_late" })),
    );
    await expect(github.login(ctx())).rejects.toMatchObject({
      code: "GITHUB_DEVICE_TIMEOUT",
      message: expect.stringContaining("timed out"),
    });
    // No poll after the deadline, so a late approval cannot sneak a token in.
    expect(requests.map((r) => r.url)).toEqual(["https://github.com/login/device/code"]);
    expect(await readVault(h.dir)).toEqual({});
  });

  test("provision attaches to the account, or to an explicit repo owner", async () => {
    const auth = { token: "t", identity: { login: "mason" } };
    expect(await github.provision(ctx(), auth, {})).toEqual({
      id: "mason",
      displayName: "@mason",
    });
    expect(await github.provision(ctx(), auth, { existingResourceId: "org/repo" })).toEqual({
      id: "org/repo",
      displayName: "org/repo",
    });
  });

  test("healthcheck reports a missing token before touching the network", async () => {
    mockFetch(() => new Response("{}"));
    expect(await github.healthcheck?.(ctx(), entry("github"))).toEqual({
      kind: "error",
      detail: "GITHUB_TOKEN missing from vault",
    });
    expect(requests).toHaveLength(0);
    expect(github.dashboardUrl?.(entry("github"))).toBe("https://github.com");
  });
});

describe("turso", () => {
  test("headless login without a vault token is refused before any request", async () => {
    mockFetch(() => new Response("{}"));
    await expect(turso.login(ctx())).rejects.toMatchObject({
      code: "TURSO_AUTH_REQUIRED",
      message: expect.stringContaining("No valid Turso token in vault."),
    });
    expect(requests).toHaveLength(0);
  });

  test("a pasted token is validated as a bearer token, stored, and its string fields kept", async () => {
    mockFetch(() => new Response(JSON.stringify({ exp: 1_900_000_000, username: "acme" })));
    const auth = await turso.login(ctx({ interactive: true, prompt: async () => " tt_good " }));
    expect(auth).toEqual({ token: "tt_good", identity: { username: "acme" } });
    expect(requests[0]?.url).toBe("https://api.turso.tech/v1/auth/validate");
    expect(requests[0]?.headers.Authorization).toBe("Bearer tt_good");
    expect((await readVault(h.dir)).TURSO_PLATFORM_TOKEN).toBe("tt_good");
  });

  test("a rejected paste fails with TURSO_AUTH_INVALID and stores nothing", async () => {
    mockFetch(() => new Response("no", { status: 401 }));
    await expect(
      turso.login(ctx({ interactive: true, prompt: async () => "tt_bad" })),
    ).rejects.toMatchObject({
      code: "TURSO_AUTH_INVALID",
      message: expect.stringContaining("Turso rejected that token."),
    });
    expect(await readVault(h.dir)).toEqual({});
  });

  test("a cached token that still validates is reused without prompting", async () => {
    h.cleanup();
    h = setupFakePhantom({ TURSO_PLATFORM_TOKEN: "tt_cached" }, { legacyHeadlessReveal: true });
    mockFetch(() => new Response(JSON.stringify({ username: "acme" })));
    expect(await turso.login(ctx())).toEqual({
      token: "tt_cached",
      identity: { username: "acme" },
    });
    expect(h.callsTo("add")).toEqual([]);
  });

  test("a revoked cached token warns and, headless, asks for a token instead of prompting", async () => {
    h.cleanup();
    h = setupFakePhantom({ TURSO_PLATFORM_TOKEN: "tt_revoked" }, { legacyHeadlessReveal: true });
    const logs: string[] = [];
    mockFetch(() => new Response("no", { status: 401 }));
    await expect(turso.login(ctx({ log: (e) => logs.push(e.msg) }))).rejects.toMatchObject({
      code: "TURSO_AUTH_REQUIRED",
    });
    expect(logs).toEqual(["Cached Turso token invalid."]);
    expect((await readVault(h.dir)).TURSO_PLATFORM_TOKEN).toBe("tt_revoked");
  });
});

describe("aws", () => {
  const STS_OK =
    "<GetCallerIdentityResponse><Arn>arn:aws:iam::111:user/me</Arn><UserId>AID</UserId><Account>111</Account></GetCallerIdentityResponse>";

  test("headless login without vault credentials is refused before any request", async () => {
    mockFetch(() => new Response(STS_OK));
    await expect(aws.login(ctx())).rejects.toMatchObject({ code: "AWS_AUTH_REQUIRED" });
    expect(requests).toHaveLength(0);
  });

  test("login signs an STS GetCallerIdentity call and never sends the secret key", async () => {
    mockFetch(() => new Response(STS_OK));
    const answers: Record<string, string> = {
      AWS_ACCESS_KEY_ID: "AKIAEXAMPLE",
      AWS_SECRET_ACCESS_KEY: "very-secret-key",
    };
    const auth = await aws.login(
      ctx({ interactive: true, prompt: async (r) => answers[r.message] }),
    );
    expect(auth.token).toBe("AKIAEXAMPLE:very-secret-key");
    expect(auth.identity).toEqual({
      Arn: "arn:aws:iam::111:user/me",
      UserId: "AID",
      Account: "111",
    });
    const sent = requests[0];
    expect(sent?.url).toBe("https://sts.amazonaws.com/");
    expect(sent?.headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/\d{8}\/us-east-1\/sts\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
    expect(JSON.stringify(sent)).not.toContain("very-secret-key");
    const vault = await readVault(h.dir);
    expect(vault.AWS_ACCESS_KEY_ID).toBe("AKIAEXAMPLE");
    expect(vault.AWS_SECRET_ACCESS_KEY).toBe("very-secret-key");
  });

  test("login rejects credentials AWS refuses and stores neither key", async () => {
    mockFetch(() => new Response("<Error/>", { status: 403 }));
    await expect(
      aws.login(ctx({ interactive: true, prompt: async () => "synthetic" })),
    ).rejects.toMatchObject({ code: "AWS_AUTH_INVALID" });
    expect(await readVault(h.dir)).toEqual({});
  });

  test("an STS answer without an Arn is treated as invalid credentials", async () => {
    mockFetch(() => new Response("<GetCallerIdentityResponse/>"));
    await expect(
      aws.login(ctx({ interactive: true, prompt: async () => "synthetic" })),
    ).rejects.toMatchObject({ code: "AWS_AUTH_INVALID" });
  });

  test("provision attaches to the caller's account with the region hint or us-east-1", async () => {
    const auth = { token: "a:b", identity: { Account: "111", Arn: "arn:x" } };
    expect(await aws.provision(ctx(), auth, { hints: { region: "eu-west-1" } })).toEqual({
      id: "111",
      displayName: "arn:x",
      region: "eu-west-1",
    });
    expect((await aws.provision(ctx(), { token: "a:b" } as never, {})).region).toBe("us-east-1");
  });

  test("materialize splits the handle on the first colon and rejects malformed handles", async () => {
    const res = { id: "111", displayName: "x", region: "eu-west-1" };
    const out = await aws.materialize(ctx(), res, { token: "AKIA:sec:with:colons", identity: {} });
    expect(out.secrets).toEqual({
      AWS_ACCESS_KEY_ID: "AKIA",
      AWS_SECRET_ACCESS_KEY: "sec:with:colons",
      AWS_REGION: "eu-west-1",
    });
    for (const token of ["nocolon", ":secretonly", "idonly:"]) {
      await expect(aws.materialize(ctx(), res, { token, identity: {} })).rejects.toMatchObject({
        code: "AWS_AUTH_MALFORMED",
      });
    }
  });

  test("healthcheck uses the stored region's endpoint and reports invalid credentials", async () => {
    h.cleanup();
    h = setupFakePhantom(
      { AWS_ACCESS_KEY_ID: "AKIA", AWS_SECRET_ACCESS_KEY: "sec", AWS_REGION: "eu-west-1" },
      { legacyHeadlessReveal: true },
    );
    mockFetch(() => new Response(STS_OK));
    expect((await aws.healthcheck?.(ctx(), entry("aws")))?.kind).toBe("ok");
    expect(requests[0]?.url).toBe("https://sts.eu-west-1.amazonaws.com/");

    mockFetch(() => new Response("denied", { status: 403 }));
    expect(await aws.healthcheck?.(ctx(), entry("aws"))).toEqual({
      kind: "error",
      detail: "credentials invalid",
    });
  });

  test("healthcheck without stored credentials says so", async () => {
    expect(await aws.healthcheck?.(ctx(), entry("aws"))).toEqual({
      kind: "error",
      detail: "AWS credentials missing from vault",
    });
    expect(aws.dashboardUrl?.(entry("aws"))).toBe("https://console.aws.amazon.com");
  });
});
