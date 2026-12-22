/**
 * Vercel provider behaviour behind `stack add vercel` and `stack status`:
 * token login, create-or-attach provisioning, materialization and the
 * healthcheck. Deletion statuses are pinned in provider-deprovision.test.ts.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ServiceEntry } from "../config.ts";
import { StackError } from "../errors.ts";
import type { ProviderContext } from "../providers/_base.ts";
import vercel from "../providers/vercel.ts";
import { type Harness, readVault, setupFakePhantom } from "./_harness.ts";

const API = "https://api.vercel.com";
const realFetch = globalThis.fetch;

type Route = (init?: RequestInit) => Response;
let routes: Record<string, Route>;
let requested: Array<{ method: string; url: string; auth: string | null; body?: string }>;
let h: Harness;

beforeEach(() => {
  // Login/healthcheck read a stored token back, which needs the legacy reveal path.
  h = setupFakePhantom({}, { legacyHeadlessReveal: true });
  routes = {};
  requested = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    requested.push({
      method,
      url,
      auth: new Headers(init?.headers).get("authorization"),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const route = routes[`${method} ${url}`];
    return route ? route(init) : new Response("not found", { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  h.cleanup();
});

function ctx(overrides: Partial<ProviderContext> = {}): ProviderContext & { logs: string[] } {
  const logs: string[] = [];
  return { cwd: h.dir, interactive: false, log: (e) => logs.push(e.msg), logs, ...overrides };
}

const auth = { token: "synthetic-vercel-token", identity: {} };
const json = (body: unknown) => () => Response.json(body);
const status = (code: number) => () => new Response("", { status: code });

function entry(resource_id?: string): ServiceEntry {
  return {
    provider: "vercel",
    resource_id,
    secrets: ["VERCEL_TOKEN"],
    created_at: new Date().toISOString(),
  };
}

async function rejection(p: Promise<unknown>): Promise<StackError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(StackError);
    return err as StackError;
  }
  throw new Error("expected a StackError");
}

describe("vercel login", () => {
  test("reuses a cached token that Vercel still accepts", async () => {
    const { addSecret } = await import("../phantom.ts");
    await addSecret("VERCEL_TOKEN", "synthetic-cached");
    routes[`GET ${API}/v2/user`] = json({ user: { uid: "u1", username: "dev", softBlock: null } });

    const handle = await vercel.login(ctx());
    expect(handle).toEqual({ token: "synthetic-cached", identity: { uid: "u1", username: "dev" } });
    expect(requested[0].auth).toBe("Bearer synthetic-cached");
  });

  test("a 200 without a user object is not a valid identity", async () => {
    const { addSecret } = await import("../phantom.ts");
    await addSecret("VERCEL_TOKEN", "synthetic-cached");
    routes[`GET ${API}/v2/user`] = json({ error: "odd" });
    const c = ctx();
    const err = await rejection(vercel.login(c));
    expect(err.code).toBe("VERCEL_AUTH_REQUIRED");
    expect(c.logs.some((m) => m.includes("Cached Vercel token invalid"))).toBe(true);
  });

  test("an interactive login verifies the pasted token and stores it trimmed", async () => {
    routes[`GET ${API}/v2/user`] = (init) =>
      new Headers(init?.headers).get("authorization") === "Bearer synthetic-fresh"
        ? Response.json({ user: { uid: "u1" } })
        : new Response("", { status: 403 });
    const handle = await vercel.login(
      ctx({ interactive: true, prompt: async () => " synthetic-fresh\n" }),
    );
    expect(handle.token).toBe("synthetic-fresh");
    expect((await readVault(h.dir)).VERCEL_TOKEN).toBe("synthetic-fresh");
  });

  test("a pasted token Vercel rejects is not stored", async () => {
    routes[`GET ${API}/v2/user`] = status(403);
    const err = await rejection(
      vercel.login(ctx({ interactive: true, prompt: async () => "synthetic-bad" })),
    );
    expect(err.code).toBe("VERCEL_AUTH_INVALID");
    expect((await readVault(h.dir)).VERCEL_TOKEN).toBeUndefined();
  });
});

describe("vercel provision", () => {
  test("creates a stack-* project when no --use is given", async () => {
    routes[`POST ${API}/v11/projects`] = (init) => {
      const { name } = JSON.parse(String(init?.body));
      return Response.json({ id: "prj_new", name });
    };
    const c = ctx();
    const resource = await vercel.provision(c, auth, {});
    expect(resource.id).toBe("prj_new");
    expect(resource.displayName).toMatch(/^stack-[a-z0-9]+$/);
    expect(requested[0].auth).toBe(`Bearer ${auth.token}`);
    expect(c.logs.join("\n")).toContain(resource.displayName);
  });

  test("a refused create is reported with its status and is not retried", async () => {
    routes[`POST ${API}/v11/projects`] = () => new Response("quota", { status: 500 });
    const err = await rejection(vercel.provision(ctx(), auth, {}));
    expect(err.code).toBe("VERCEL_CREATE_FAILED");
    expect(err.message).toContain("500");
    expect(err.message).not.toContain("quota");
    // POST is not idempotent: a retry could create a second project.
    expect(requested.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  test("--use attaches to an existing project by id or name", async () => {
    routes[`GET ${API}/v9/projects/my-site`] = json({ id: "prj_123", name: "my-site" });
    const resource = await vercel.provision(ctx(), auth, { existingResourceId: "my-site" });
    expect(resource).toEqual({ id: "prj_123", displayName: "my-site" });
    expect(requested.some((r) => r.method === "POST")).toBe(false);
  });

  test("--use of an unknown project is VERCEL_PROJECT_NOT_FOUND", async () => {
    const err = await rejection(vercel.provision(ctx(), auth, { existingResourceId: "nope" }));
    expect(err.code).toBe("VERCEL_PROJECT_NOT_FOUND");
  });

  test("--use with a revoked token reports the HTTP status, not 'not found'", async () => {
    routes[`GET ${API}/v9/projects/my-site`] = status(403);
    const err = await rejection(vercel.provision(ctx(), auth, { existingResourceId: "my-site" }));
    expect(err.code).toBe("VERCEL_API_ERROR");
    expect(err.message).toContain("403");
  });

  test("--use cannot retarget the authenticated request at another endpoint", async () => {
    await rejection(vercel.provision(ctx(), auth, { existingResourceId: "../v2/user" }));
    expect(requested).toHaveLength(1);
    expect(requested[0].url).toBe(`${API}/v9/projects/..%2Fv2%2Fuser`);
  });

  test.each(["", ".", ".."])("refuses non-project segment %j before any request", async (id) => {
    expect((await rejection(vercel.provision(ctx(), auth, { existingResourceId: id }))).code).toBe(
      "VERCEL_BAD_RESOURCE_ID",
    );
    expect((await rejection(vercel.deprovision!(ctx(), auth, id))).code).toBe(
      "VERCEL_BAD_RESOURCE_ID",
    );
    expect(requested).toHaveLength(0);
  });
});

describe("vercel materialize, healthcheck and dashboard", () => {
  test("materialize stores the token and links the project dashboard", async () => {
    const m = await vercel.materialize(ctx(), { id: "prj_123", displayName: "my-site" }, auth);
    expect(m.secrets).toEqual({ VERCEL_TOKEN: auth.token });
    expect(m.urls?.project).toBe("https://vercel.com/dashboard/prj_123");
  });

  test("missing token is an error, missing resource_id a warning", async () => {
    expect((await vercel.healthcheck?.(ctx(), entry("prj_123")))?.kind).toBe("error");
    const { addSecret } = await import("../phantom.ts");
    await addSecret("VERCEL_TOKEN", "synthetic-cached");
    expect(await vercel.healthcheck?.(ctx(), entry())).toEqual({
      kind: "warn",
      detail:
        "no resource id recorded on this machine. Attach the existing resource with `stack add vercel --use <id>`.",
    });
  });

  test("ok when the project is readable; distinguishes missing from unauthorized", async () => {
    const { addSecret } = await import("../phantom.ts");
    await addSecret("VERCEL_TOKEN", "synthetic-cached");
    routes[`GET ${API}/v9/projects/prj_123`] = json({ id: "prj_123", name: "my-site" });
    routes[`GET ${API}/v9/projects/prj_locked`] = status(401);

    expect((await vercel.healthcheck?.(ctx(), entry("prj_123")))?.kind).toBe("ok");
    expect(await vercel.healthcheck?.(ctx(), entry("prj_gone"))).toEqual({
      kind: "error",
      detail:
        "prj_gone not found (deleted, or owned by another account). Attach the right resource with `stack add vercel --use <id>`, or drop the service with `stack remove vercel`.",
    });
    expect(await vercel.healthcheck?.(ctx(), entry("prj_locked"))).toEqual({
      kind: "error",
      detail:
        "HTTP 401. The stored vercel credential was rejected (expired or revoked). Run `stack login vercel`, then retry.",
    });
  });

  test("dashboardUrl points at the project, or the dashboard root when unknown", () => {
    expect(vercel.dashboardUrl?.(entry("prj_123"))).toBe("https://vercel.com/dashboard/prj_123");
    expect(vercel.dashboardUrl?.(entry())).toBe("https://vercel.com/dashboard");
  });
});
