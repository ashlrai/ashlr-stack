/**
 * Sentry provider behaviour behind `stack add sentry` and `stack status`:
 * token login, attach-to-existing provisioning, DSN materialization and the
 * healthcheck. Only Sentry's HTTP API is faked; the vault is the fake Phantom.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ServiceEntry } from "../config.ts";
import { StackError } from "../errors.ts";
import type { ProviderContext } from "../providers/_base.ts";
import sentry from "../providers/sentry.ts";
import { type Harness, readVault, setupFakePhantom } from "./_harness.ts";

const API = "https://sentry.io/api/0";
const realFetch = globalThis.fetch;

type Route = (init?: RequestInit) => Response;
let routes: Record<string, Route>;
let requested: Array<{ url: string; auth: string | null }>;
let h: Harness;

beforeEach(() => {
  // Login/healthcheck read a stored token back, which needs the legacy reveal path.
  h = setupFakePhantom({}, { legacyHeadlessReveal: true });
  routes = {};
  requested = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requested.push({ url, auth: new Headers(init?.headers).get("authorization") });
    const route = routes[url];
    return route ? route(init) : new Response("not found", { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  h.cleanup();
});

function ctx(overrides: Partial<ProviderContext> = {}): ProviderContext & { logs: string[] } {
  const logs: string[] = [];
  return {
    cwd: h.dir,
    interactive: false,
    log: (e) => logs.push(e.msg),
    logs,
    ...overrides,
  };
}

const auth = { token: "synthetic-sentry-token", identity: {} };
const json = (body: unknown) => () => Response.json(body);
const status = (code: number) => () => new Response("", { status: code });

function entry(resource_id?: string): ServiceEntry {
  return {
    provider: "sentry",
    resource_id,
    secrets: ["SENTRY_AUTH_TOKEN"],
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

describe("sentry login", () => {
  test("reuses a cached token that Sentry still accepts", async () => {
    const { addSecret } = await import("../phantom.ts");
    await addSecret("SENTRY_AUTH_TOKEN", "synthetic-cached");
    routes[`${API}/users/me/`] = json({ id: "7", email: "dev@example.test", isActive: true });

    const handle = await sentry.login(ctx());
    expect(handle.token).toBe("synthetic-cached");
    // Identity keeps only string fields.
    expect(handle.identity).toEqual({ id: "7", email: "dev@example.test" });
    expect(requested[0].auth).toBe("Bearer synthetic-cached");
  });

  test("non-interactive login without a valid token fails with SENTRY_AUTH_REQUIRED", async () => {
    const err = await rejection(sentry.login(ctx()));
    expect(err.code).toBe("SENTRY_AUTH_REQUIRED");
  });

  test("an interactive login verifies the pasted token and stores it trimmed", async () => {
    routes[`${API}/users/me/`] = (init) =>
      new Headers(init?.headers).get("authorization") === "Bearer synthetic-fresh"
        ? Response.json({ id: "7" })
        : new Response("", { status: 401 });
    const handle = await sentry.login(
      ctx({ interactive: true, prompt: async () => "  synthetic-fresh  " }),
    );
    expect(handle).toEqual({ token: "synthetic-fresh", identity: { id: "7" } });
    expect((await readVault(h.dir)).SENTRY_AUTH_TOKEN).toBe("synthetic-fresh");
  });

  test("a stale cached token warns and falls through to the prompt", async () => {
    const { addSecret } = await import("../phantom.ts");
    await addSecret("SENTRY_AUTH_TOKEN", "synthetic-stale");
    routes[`${API}/users/me/`] = status(401);
    let prompted = 0;
    const c = ctx({
      interactive: true,
      prompt: async () => {
        prompted++;
        return "synthetic-also-bad";
      },
    });
    const err = await rejection(sentry.login(c));
    expect(err.code).toBe("SENTRY_AUTH_INVALID");
    expect(prompted).toBe(1);
    expect(c.logs.some((m) => m.includes("Cached Sentry token invalid"))).toBe(true);
  });

  test("a pasted token Sentry rejects is not stored", async () => {
    routes[`${API}/users/me/`] = status(401);
    const err = await rejection(
      sentry.login(ctx({ interactive: true, prompt: async () => "synthetic-bad" })),
    );
    expect(err.code).toBe("SENTRY_AUTH_INVALID");
    expect((await readVault(h.dir)).SENTRY_AUTH_TOKEN).toBeUndefined();
  });
});

describe("sentry provision", () => {
  test("--use org/project attaches without any API call", async () => {
    const resource = await sentry.provision(ctx(), auth, { existingResourceId: "acme/web-app" });
    expect(resource).toEqual({ id: "acme/web-app", displayName: "web-app" });
    expect(requested).toHaveLength(0);
  });

  test.each(["acme", "acme/", "/web", "acme/web/extra", "acme/../users", "acme/web?x=1", ""])(
    "rejects malformed --use %p",
    async (id) => {
      // An empty id means "no --use": it lists orgs instead, which this fixture refuses.
      if (id === "") routes[`${API}/organizations/`] = json([]);
      const err = await rejection(sentry.provision(ctx(), auth, { existingResourceId: id }));
      expect(err.code).toBe(id === "" ? "SENTRY_NO_ORGS" : "SENTRY_BAD_RESOURCE_ID");
    },
  );

  test("attaches to the first project of the first org and says so", async () => {
    routes[`${API}/organizations/`] = json([{ slug: "acme", name: "Acme" }]);
    routes[`${API}/organizations/acme/projects/`] = json([
      { slug: "web", name: "Web" },
      { slug: "api", name: "API" },
    ]);
    const c = ctx();
    const resource = await sentry.provision(c, auth, {});
    expect(resource).toEqual({ id: "acme/web", displayName: "Web" });
    expect(c.logs.join("\n")).toContain("acme/web");
  });

  test("an org with no projects explains how to pick one", async () => {
    routes[`${API}/organizations/`] = json([{ slug: "acme", name: "Acme" }]);
    routes[`${API}/organizations/acme/projects/`] = json([]);
    const err = await rejection(sentry.provision(ctx(), auth, {}));
    expect(err.code).toBe("SENTRY_NO_PROJECTS");
    expect(err.message).toContain("--use acme/");
  });

  test("a refused org listing reports the HTTP status, not 'no organizations'", async () => {
    routes[`${API}/organizations/`] = status(403);
    const err = await rejection(sentry.provision(ctx(), auth, {}));
    expect(err.code).toBe("SENTRY_API_ERROR");
    expect(err.message).toContain("403");
  });

  test("a refused project listing reports the HTTP status, not 'no projects'", async () => {
    routes[`${API}/organizations/`] = json([{ slug: "acme", name: "Acme" }]);
    routes[`${API}/organizations/acme/projects/`] = status(401);
    const err = await rejection(sentry.provision(ctx(), auth, {}));
    expect(err.code).toBe("SENTRY_API_ERROR");
    expect(err.message).toContain("401");
  });
});

describe("sentry materialize", () => {
  test("writes token, DSN, org and project and wires the Sentry MCP server", async () => {
    routes[`${API}/projects/acme/web/keys/`] = json([
      { dsn: { public: "https://pub@o1.ingest.sentry.io/1" } },
      { dsn: { public: "https://second@o1.ingest.sentry.io/1" } },
    ]);
    const m = await sentry.materialize(ctx(), { id: "acme/web", displayName: "web" }, auth);
    expect(m.secrets).toEqual({
      SENTRY_AUTH_TOKEN: auth.token,
      SENTRY_DSN: "https://pub@o1.ingest.sentry.io/1",
      SENTRY_ORG: "acme",
      SENTRY_PROJECT: "web",
    });
    expect(m.mcp?.name).toBe("sentry");
    // The MCP config references the vault, never the literal token.
    expect(JSON.stringify(m.mcp)).not.toContain(auth.token);
    expect(m.mcp?.env?.SENTRY_AUTH_TOKEN).toBe("$(phantom reveal SENTRY_AUTH_TOKEN)");
    expect(m.urls?.dashboard).toBe("https://sentry.io/organizations/acme/projects/web/");
  });

  test("omits SENTRY_DSN when the project has no client keys", async () => {
    routes[`${API}/projects/acme/web/keys/`] = json([]);
    const m = await sentry.materialize(ctx(), { id: "acme/web", displayName: "web" }, auth);
    expect(m.secrets.SENTRY_DSN).toBeUndefined();
    expect(m.secrets.SENTRY_PROJECT).toBe("web");
  });
});

describe("sentry healthcheck and dashboard", () => {
  test("missing token is an error, missing resource_id a warning", async () => {
    expect((await sentry.healthcheck?.(ctx(), entry("acme/web")))?.kind).toBe("error");
    const { addSecret } = await import("../phantom.ts");
    await addSecret("SENTRY_AUTH_TOKEN", "synthetic-cached");
    expect(await sentry.healthcheck?.(ctx(), entry())).toEqual({
      kind: "warn",
      detail:
        "no resource id recorded on this machine. Attach the existing resource with `stack add sentry --use <org-slug>/<project-slug>`.",
    });
    expect(await sentry.healthcheck?.(ctx(), entry("not-a-pair"))).toEqual({
      kind: "error",
      detail:
        'resource id "not-a-pair" is not `org-slug/project-slug`. Attach it again with `stack add sentry --use <org-slug>/<project-slug>`.',
    });
  });

  test("ok when the project is readable, HTTP status when it is not", async () => {
    const { addSecret } = await import("../phantom.ts");
    await addSecret("SENTRY_AUTH_TOKEN", "synthetic-cached");
    routes[`${API}/projects/acme/web/`] = json({ slug: "web" });
    expect((await sentry.healthcheck?.(ctx(), entry("acme/web")))?.kind).toBe("ok");
    expect(await sentry.healthcheck?.(ctx(), entry("acme/gone"))).toEqual({
      kind: "error",
      detail:
        "acme/gone not found (deleted, or owned by another account). Attach the right resource with `stack add sentry --use <id>`, or drop the service with `stack remove sentry`.",
    });
  });

  test("a malformed resource_id is reported without calling Sentry", async () => {
    const { addSecret } = await import("../phantom.ts");
    await addSecret("SENTRY_AUTH_TOKEN", "synthetic-cached");
    const result = await sentry.healthcheck?.(ctx(), entry("acme"));
    expect(result?.kind).toBe("error");
    expect(requested).toHaveLength(0);
  });

  test("dashboardUrl points at the project, or the Sentry home when unknown", () => {
    expect(sentry.dashboardUrl?.(entry("acme/web"))).toBe(
      "https://sentry.io/organizations/acme/projects/web/",
    );
    expect(sentry.dashboardUrl?.(entry())).toBe("https://sentry.io");
    expect(sentry.dashboardUrl?.(entry("acme"))).toBe("https://sentry.io");
  });
});
