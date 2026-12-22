import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ServiceEntry } from "../config.ts";
import type { ProviderContext } from "../providers/_base.ts";
import supabase from "../providers/supabase.ts";
import { type Harness, setupFakePhantom } from "./_harness.ts";

/**
 * Supabase provider contract beyond the happy path: adopting a project,
 * organization handling, missing keys, health states, dashboard URLs and the
 * guarded delete. Statuses are 4xx so the retry helper never sleeps.
 */
describe("supabase provider contract (mocked fetch)", () => {
  let h: Harness;
  let realFetch: typeof fetch;
  let logs: Array<{ level: string; msg: string }>;
  let ctx: ProviderContext;
  const auth = { token: "sbp_token" };
  const entry = (resource_id?: string): ServiceEntry => ({
    provider: "supabase",
    resource_id,
    secrets: [],
    created_at: "2026-01-01T00:00:00Z",
  });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const respond = (fn: (url: string, init?: RequestInit) => Response) => {
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) =>
      fn(String(url), init)) as unknown as typeof fetch;
  };

  beforeEach(() => {
    h = setupFakePhantom({ SUPABASE_ANON_KEY: "anon-key" }, { legacyHeadlessReveal: true });
    realFetch = globalThis.fetch;
    logs = [];
    ctx = { cwd: process.cwd(), interactive: false, log: (e) => logs.push(e) };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    h.cleanup();
  });

  test("an existing project ref is adopted and a 404 is a clear not-found", async () => {
    respond((u) =>
      u.endsWith("/v1/projects/abcdefghij")
        ? json({ id: "abcdefghij", name: "prod", region: "eu-west-1", organization_id: "o1" })
        : new Response("", { status: 404 }),
    );
    const resource = await supabase.provision(ctx, auth, { existingResourceId: "abcdefghij" });
    expect(resource).toEqual({
      id: "abcdefghij",
      displayName: "prod",
      region: "eu-west-1",
      meta: { organization_id: "o1" },
    });
    const err = await supabase
      .provision(ctx, auth, { existingResourceId: "missingref" })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "SUPABASE_PROJECT_NOT_FOUND" });
    expect((err as Error).message).toContain("missingref");
  });

  test("a non-404 failure reading an existing project is not reported as not-found", async () => {
    respond(() => new Response("forbidden", { status: 403 }));
    const err = await supabase
      .provision(ctx, auth, { existingResourceId: "abcdefghij" })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "SUPABASE_PROJECT_FAILED" });
  });

  test("an account with no organizations is told to create one; a refused list is an API error", async () => {
    respond(() => json([]));
    expect(await supabase.provision(ctx, auth, {}).catch((e: unknown) => e)).toMatchObject({
      code: "SUPABASE_NO_ORGS",
    });
    respond(() => new Response("no", { status: 401 }));
    expect(await supabase.provision(ctx, auth, {}).catch((e: unknown) => e)).toMatchObject({
      code: "SUPABASE_ORGS_FAILED",
    });
  });

  test("several organizations default to the first, say so, and honour the region hint", async () => {
    let created: Record<string, string> | undefined;
    respond((_u, init) => {
      if (init?.method === "POST") {
        created = JSON.parse(String(init.body));
        return json({ id: "newref", name: "n", region: "ap-southeast-1", organization_id: "o1" });
      }
      return json([
        { id: "o1", name: "First" },
        { id: "o2", name: "Second" },
      ]);
    });
    await supabase.provision(ctx, auth, { hints: { region: "ap-southeast-1" } });
    expect(created?.organization_id).toBe("o1");
    expect(created?.region).toBe("ap-southeast-1");
    expect(created?.plan).toBe("free");
    expect(logs.some((l) => l.level === "warn" && l.msg.includes('"First"'))).toBe(true);
  });

  test("materialize fails when either key is missing or the key list is refused", async () => {
    const resource = { id: "abcdefghij", displayName: "p" };
    respond(() => json([{ name: "anon", api_key: "a" }]));
    expect(await supabase.materialize(ctx, resource, auth).catch((e: unknown) => e)).toMatchObject({
      code: "SUPABASE_KEYS_MISSING",
    });
    respond(() => new Response("no", { status: 403 }));
    expect(await supabase.materialize(ctx, resource, auth).catch((e: unknown) => e)).toMatchObject({
      code: "SUPABASE_KEYS_FAILED",
    });
  });

  test("materialize wires the MCP server to the vault token, never the token itself", async () => {
    respond(() =>
      json([
        { name: "anon", api_key: "a" },
        { name: "service_role", api_key: "s" },
      ]),
    );
    const out = await supabase.materialize(ctx, { id: "abcdefghij", displayName: "p" }, auth);
    expect(out.secrets.SUPABASE_URL).toBe("https://abcdefghij.supabase.co");
    expect(out.mcp?.args).toContain("abcdefghij");
    expect(JSON.stringify(out.mcp)).not.toContain(auth.token);
    expect(out.urls?.dashboard).toBe("https://supabase.com/dashboard/project/abcdefghij");
  });

  test("healthcheck reports ok, warn on a non-2xx, error on a network failure or missing inputs", async () => {
    respond(() => json({}));
    expect(await supabase.healthcheck?.(ctx, entry("abcdefghij"))).toMatchObject({ kind: "ok" });
    respond(() => new Response("", { status: 401 }));
    expect(await supabase.healthcheck?.(ctx, entry("abcdefghij"))).toEqual({
      kind: "warn",
      detail: "HTTP 401",
    });
    respond(() => {
      throw new Error("socket closed");
    });
    const down = await supabase.healthcheck?.(ctx, entry("abcdefghij"));
    expect(down?.kind).toBe("error");
    expect(down).toMatchObject({ detail: expect.stringContaining("abcdefghij.supabase.co") });
    expect(await supabase.healthcheck?.(ctx, entry())).toEqual({
      kind: "error",
      detail:
        "no resource id recorded on this machine. Attach the existing resource with `stack add supabase --use <project-ref>`.",
    });
    h.cleanup();
    h = setupFakePhantom({}, { legacyHeadlessReveal: true });
    expect(await supabase.healthcheck?.(ctx, entry("abcdefghij"))).toEqual({
      kind: "error",
      detail: "SUPABASE_ANON_KEY missing from vault",
    });
  });

  test("dashboardUrl points at the project, or the dashboard root without a resource", () => {
    expect(supabase.dashboardUrl?.(entry("abcdefghij"))).toBe(
      "https://supabase.com/dashboard/project/abcdefghij",
    );
    expect(supabase.dashboardUrl?.(entry())).toBe("https://supabase.com/dashboard");
  });

  test("deprovision accepts only HTTP 200; a 404 stays unconfirmed", async () => {
    respond(() => new Response("", { status: 200 }));
    await supabase.deprovision?.(ctx, auth, "abcdefghij");
    for (const status of [404, 403]) {
      respond(() => new Response("", { status }));
      const err = await supabase.deprovision?.(ctx, auth, "abcdefghij").catch((e: unknown) => e);
      expect(err).toMatchObject({ code: "SUPABASE_DELETE_FAILED" });
    }
  });

  test("a rejected cached token is not reused and a non-interactive login fails closed", async () => {
    h.cleanup();
    h = setupFakePhantom({ STACK_SUPABASE_ACCESS_TOKEN: "stale" }, { legacyHeadlessReveal: true });
    const saved = process.env.SUPABASE_STACK_CLIENT_ID;
    process.env.SUPABASE_STACK_CLIENT_ID = "";
    try {
      respond(() => new Response("", { status: 401 }));
      const err = await supabase.login(ctx).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(logs.some((l) => l.msg.includes("Cached Supabase token invalid"))).toBe(true);
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, "SUPABASE_STACK_CLIENT_ID");
      else process.env.SUPABASE_STACK_CLIENT_ID = saved;
    }
  });
});
