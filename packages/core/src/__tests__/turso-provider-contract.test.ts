import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ServiceEntry } from "../config.ts";
import type { ProviderContext } from "../providers/_base.ts";
import turso from "../providers/turso.ts";
import { type Harness, setupFakePhantom } from "./_harness.ts";

/**
 * Turso provider contract beyond the happy path: adopting an existing
 * database, refusals from the Platform API, health states, dashboard URLs
 * and the guarded delete. Statuses are 4xx so the retry helper never sleeps.
 */
describe("turso provider contract (mocked fetch)", () => {
  let h: Harness;
  let realFetch: typeof fetch;
  const ctx: ProviderContext = { cwd: process.cwd(), interactive: false, log: () => {} };
  const auth = { token: "turso-platform-token", identity: {} };
  const entry = (resource_id?: string): ServiceEntry => ({
    provider: "turso",
    resource_id,
    secrets: [],
    created_at: "2026-01-01T00:00:00Z",
  });
  const respond = (fn: (url: string, init?: RequestInit) => Response) => {
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) =>
      fn(String(url), init)) as unknown as typeof fetch;
  };

  beforeEach(() => {
    h = setupFakePhantom(
      { TURSO_PLATFORM_TOKEN: "turso-platform-token" },
      { legacyHeadlessReveal: true },
    );
    realFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    h.cleanup();
  });

  test("an unreadable organization list reads as no organization", async () => {
    respond(() => new Response("nope", { status: 401 }));
    const err = await turso.provision(ctx, auth, {}).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "TURSO_NO_ORGS" });
  });

  test("an existing org/db id is adopted with no network call at all", async () => {
    respond(() => {
      throw new Error("adoption must not touch the API");
    });
    const resource = await turso.provision(ctx, auth, { existingResourceId: "acme/prod-db" });
    expect(resource).toEqual({
      id: "acme/prod-db",
      displayName: "prod-db",
      meta: { org_slug: "acme", db_name: "prod-db" },
    });
  });

  test("an existing id that is not org/db is refused instead of adopted half-formed", async () => {
    respond(() => new Response(JSON.stringify([{ slug: "a", name: "A" }]), { status: 200 }));
    for (const id of ["prod-db", "acme/", "/prod-db"]) {
      const err = await turso
        .provision(ctx, auth, { existingResourceId: id })
        .catch((e: unknown) => e);
      expect(err).toMatchObject({ code: "TURSO_RESOURCE_ID_INVALID" });
    }
  });

  test("hints pick the organization and group for a new database", async () => {
    let posted: { url: string; body: Record<string, string> } | undefined;
    respond((u, init) => {
      if (init?.method === "POST") {
        posted = { url: u, body: JSON.parse(String(init.body)) };
        return new Response(
          JSON.stringify({ database: { Name: "d1", Hostname: "d1-b.turso.io" } }),
          {
            status: 200,
          },
        );
      }
      return new Response(
        JSON.stringify([
          { slug: "a", name: "A" },
          { slug: "b", name: "B" },
        ]),
        { status: 200 },
      );
    });
    const resource = await turso.provision(ctx, auth, { hints: { orgSlug: "b", group: "eu" } });
    expect(posted?.url).toEndWith("/organizations/b/databases");
    expect(posted?.body.group).toBe("eu");
    expect(resource.id).toBe("b/d1");
  });

  test("a refused create names the database and the HTTP status", async () => {
    respond((_u, init) =>
      init?.method === "POST"
        ? new Response("quota", { status: 403 })
        : new Response(JSON.stringify([{ slug: "a", name: "A" }]), { status: 200 }),
    );
    const err = await turso.provision(ctx, auth, {}).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "TURSO_CREATE_FAILED" });
    expect((err as Error).message).toContain("HTTP 403");
  });

  test("a refused token mint fails materialize and leaks no token", async () => {
    respond(() => new Response("denied", { status: 403 }));
    const err = await turso
      .materialize(ctx, { id: "a/db1", displayName: "db1" }, auth)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "TURSO_TOKEN_FAILED" });
    expect((err as Error).message).not.toContain(auth.token);
  });

  test("materialize derives the hostname when provision did not record one", async () => {
    respond(() => new Response(JSON.stringify({ jwt: "j" }), { status: 200 }));
    const out = await turso.materialize(ctx, { id: "a/db1", displayName: "db1" }, auth);
    expect(out.secrets.TURSO_DATABASE_URL).toBe("libsql://db1-a.turso.io");
    expect(out.urls?.dashboard).toBe("https://app.turso.tech/a/databases/db1");
  });

  test("healthcheck reports ok, an HTTP error, a missing token and a missing id", async () => {
    respond(() => new Response("{}", { status: 200 }));
    expect(await turso.healthcheck?.(ctx, entry("a/db1"))).toMatchObject({ kind: "ok" });
    respond(() => new Response("gone", { status: 404 }));
    expect(await turso.healthcheck?.(ctx, entry("a/db1"))).toEqual({
      kind: "error",
      detail:
        "a/db1 not found (deleted, or owned by another account). Attach the right resource with `stack add turso --use <id>`, or drop the service with `stack remove turso`.",
    });
    respond(() => new Response("busy", { status: 503 }));
    expect(await turso.healthcheck?.(ctx, entry("a/db1"))).toEqual({
      kind: "error",
      detail:
        "HTTP 503. turso had a server error, so this is not your setup. Wait a few minutes, then retry.",
    });
    expect(await turso.healthcheck?.(ctx, entry())).toEqual({
      kind: "warn",
      detail:
        "no resource id recorded on this machine. Attach the existing resource with `stack add turso --use <org-slug>/<database>`.",
    });
    h.cleanup();
    h = setupFakePhantom({}, { legacyHeadlessReveal: true });
    expect(await turso.healthcheck?.(ctx, entry("a/db1"))).toEqual({
      kind: "error",
      detail: "TURSO_PLATFORM_TOKEN missing from vault",
    });
  });

  test("dashboardUrl points at the database, or the app root without a resource", () => {
    expect(turso.dashboardUrl?.(entry("a/db1"))).toBe("https://app.turso.tech/a/databases/db1");
    expect(turso.dashboardUrl?.(entry())).toBe("https://app.turso.tech");
  });

  test("deprovision treats 200 and 404 as done and refuses other statuses", async () => {
    const urls: string[] = [];
    for (const status of [200, 404]) {
      respond((u) => {
        urls.push(u);
        return new Response("", { status });
      });
      await turso.deprovision?.(ctx, auth, "a/db1");
    }
    expect(urls[0]).toEndWith("/organizations/a/databases/db1");
    respond(() => new Response("no", { status: 403 }));
    const err = await turso.deprovision?.(ctx, auth, "a/db1").catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "TURSO_DELETE_FAILED" });
  });

  test("deprovision rejects an id without both organization and database, before any request", async () => {
    let called = false;
    respond(() => {
      called = true;
      return new Response("", { status: 200 });
    });
    for (const id of ["", "only-org", "/db"]) {
      const err = await turso.deprovision?.(ctx, auth, id).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: "TURSO_DELETE_ID_INVALID" });
    }
    expect(called).toBe(false);
  });
});
