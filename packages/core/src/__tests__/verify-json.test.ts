import { afterEach, describe, expect, test } from "bun:test";
import { verifyListCount } from "../providers/_api-key.ts";
import { bearerHeaders, jsonBearerHeaders, verifyJson } from "../providers/_helpers.ts";

/**
 * `verifyJson` is the one credential-check body behind every provider
 * `verify` and identity probe; `verifyListCount` is its list-count shape.
 * Their contract: a verify resolves to an identity or `undefined`, never throws.
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(respond: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return respond(url, init);
  }) as typeof fetch;
  return calls;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("verifyJson", () => {
  test("maps a 2xx JSON body through pick and forwards the request init", async () => {
    const calls = stubFetch(() => json({ id: "u1", name: "Me" }));
    const identity = await verifyJson(
      "https://api.example.test/me",
      { headers: bearerHeaders("tok") },
      (body: { id?: string; name?: string }) => (body.id ? { id: body.id } : undefined),
    );
    expect(identity).toEqual({ id: "u1" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.example.test/me");
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer tok");
  });

  test("a non-2xx answer is undefined and pick never runs", async () => {
    stubFetch(() => json({ error: "nope" }, 401));
    let picked = false;
    const identity = await verifyJson("https://api.example.test/me", undefined, () => {
      picked = true;
      return {};
    });
    expect(identity).toBeUndefined();
    expect(picked).toBe(false);
  });

  test("a non-JSON body, a network error and a throwing pick are all undefined", async () => {
    stubFetch(() => new Response("<html>oops</html>", { status: 200 }));
    expect(await verifyJson("https://api.example.test/a", undefined, () => ({}))).toBeUndefined();

    // An aborted request skips the retry loop, so this reaches verifyJson's
    // catch at once; any other fetch failure ends there after its retries.
    stubFetch(() => {
      throw new DOMException("The operation was aborted.", "AbortError");
    });
    expect(await verifyJson("https://api.example.test/b", undefined, () => ({}))).toBeUndefined();

    stubFetch(() => json(null));
    expect(
      await verifyJson("https://api.example.test/c", undefined, (body: { id: string }) => ({
        id: body.id,
      })),
    ).toBeUndefined();
  });

  test("a read-only POST (GraphQL query) is retried like a GET", async () => {
    let n = 0;
    const calls = stubFetch(() =>
      ++n === 1
        ? new Response("{}", { status: 503, headers: { "retry-after": "0" } })
        : json({ data: { ok: true } }),
    );
    const identity = await verifyJson(
      "https://api.example.test/graphql",
      { method: "POST", body: "{}" },
      (body: { data?: { ok?: boolean } }) => (body.data?.ok ? { ok: "true" } : undefined),
    );
    expect(identity).toEqual({ ok: "true" });
    expect(calls).toHaveLength(2);
  });
});

describe("verifyListCount", () => {
  test("counts `data` by default", async () => {
    stubFetch(() => json({ data: [1, 2, 3] }));
    expect(await verifyListCount("https://api.example.test/models", {}, "models")).toEqual({
      models: "3",
    });
  });

  test("counts a named list key and reports 0 when it is missing", async () => {
    stubFetch(() => json({ Servers: [{ ID: 1 }, { ID: 2 }] }));
    expect(
      await verifyListCount("https://api.example.test/servers", {}, "servers", "Servers"),
    ).toEqual({ servers: "2" });

    stubFetch(() => json({}));
    expect(await verifyListCount("https://api.example.test/apps", {}, "apps", "apps")).toEqual({
      apps: "0",
    });
  });

  test("a rejected key is undefined", async () => {
    stubFetch(() => json({ error: "bad key" }, 403));
    expect(await verifyListCount("https://api.example.test/x", {}, "x", "x")).toBeUndefined();
  });
});

describe("jsonBearerHeaders", () => {
  test("adds a JSON content-type to the bearer header and lets extras win", () => {
    expect(jsonBearerHeaders("tok")).toEqual({
      Authorization: "Bearer tok",
      "content-type": "application/json",
    });
    expect(jsonBearerHeaders("tok", { Accept: "application/json" })).toEqual({
      Authorization: "Bearer tok",
      "content-type": "application/json",
      Accept: "application/json",
    });
  });
});
