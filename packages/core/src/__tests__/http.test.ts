import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { StackError } from "../errors.ts";
import { fetchWithRetry, parseRetryAfter } from "../http.ts";

let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(handler: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>): void {
  globalThis.fetch = Object.assign(handler, {
    preconnect() {
      throw new Error("Unexpected fetch preconnect in retry test.");
    },
  });
}

/**
 * `fetchWithRetry` is the single retry loop the rest of core leans on. If it
 * regressed (retrying POSTs, ignoring Retry-After, infinite loop on 5xx) we'd
 * either over-charge provider APIs or burn through rate-limit budgets. These
 * tests exercise each of the contract guarantees.
 */

describe("fetchWithRetry", () => {
  test("happy path — returns the first successful response, no retry", async () => {
    let calls = 0;
    stubFetch(async () => {
      calls++;
      return new Response("ok", { status: 200 });
    });

    const res = await fetchWithRetry("https://example.com/", undefined, {
      baseDelayMs: 1,
      maxDelayMs: 2,
    });
    expect(res.status).toBe(200);
    expect(calls).toBe(1);
  });

  test("429 triggers a retry, then succeeds", async () => {
    let calls = 0;
    stubFetch(async () => {
      calls++;
      if (calls === 1) return new Response("rate limited", { status: 429 });
      return new Response("ok", { status: 200 });
    });

    const res = await fetchWithRetry("https://example.com/", undefined, {
      baseDelayMs: 1,
      maxDelayMs: 2,
    });
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
  });

  test("500 retries `retries` times then returns the final failing response", async () => {
    let calls = 0;
    stubFetch(async () => {
      calls++;
      return new Response("server error", { status: 500 });
    });

    const res = await fetchWithRetry("https://example.com/", undefined, {
      retries: 2,
      baseDelayMs: 1,
      maxDelayMs: 2,
    });
    expect(res.status).toBe(500);
    // 1 initial + 2 retries = 3 total
    expect(calls).toBe(3);
  });

  test("honors Retry-After header (integer seconds form)", async () => {
    let calls = 0;
    const timestamps: number[] = [];
    stubFetch(async () => {
      calls++;
      timestamps.push(Date.now());
      if (calls === 1) {
        return new Response("slow down", {
          status: 429,
          headers: { "retry-after": "1" },
        });
      }
      return new Response("ok", { status: 200 });
    });

    const start = Date.now();
    const res = await fetchWithRetry("https://example.com/", undefined, {
      baseDelayMs: 10,
      // Cap is high enough to let the 1-second Retry-After pass through.
      maxDelayMs: 5000,
    });
    const elapsed = Date.now() - start;
    expect(res.status).toBe(200);
    // Server said to wait 1 second. We should have waited roughly that — at
    // minimum significantly longer than the 10ms baseDelayMs we configured.
    expect(elapsed).toBeGreaterThanOrEqual(900);
    expect(calls).toBe(2);
  });

  test("POST does NOT retry by default (non-idempotent)", async () => {
    let calls = 0;
    stubFetch(async () => {
      calls++;
      return new Response("server error", { status: 500 });
    });

    const res = await fetchWithRetry(
      "https://example.com/charge",
      { method: "POST", body: "{}" },
      { retries: 3, baseDelayMs: 1, maxDelayMs: 2 },
    );
    // Got back the 500 on the first try — never retried.
    expect(res.status).toBe(500);
    expect(calls).toBe(1);
  });

  test("a POST Request is not retried after a server or network failure", async () => {
    for (const networkFailure of [false, true]) {
      let calls = 0;
      stubFetch(async () => {
        calls++;
        if (networkFailure) throw new TypeError("fetch failed");
        return new Response(null, { status: 503 });
      });
      const request = new Request("https://example.com/charge", { method: "POST" });
      const result = fetchWithRetry(request, undefined, { baseDelayMs: 1 });
      if (networkFailure)
        await expect(result).rejects.toMatchObject({
          code: "NETWORK_UNREACHABLE",
          cause: new TypeError("fetch failed"),
        });
      else expect((await result).status).toBe(503);
      expect(calls).toBe(1);
    }
  });

  test("init method overrides the Request method when deciding whether to retry", async () => {
    let calls = 0;
    stubFetch(async () => {
      calls++;
      return new Response(null, { status: 503 });
    });
    await fetchWithRetry(
      new Request("https://example.com"),
      { method: "POST" },
      { baseDelayMs: 1 },
    );
    expect(calls).toBe(1);
  });

  test("Request and init signals interrupt retry delays, including with an external signal", async () => {
    for (const source of ["request", "init"] as const) {
      const controller = new AbortController();
      const external = new AbortController();
      let calls = 0;
      stubFetch(async () => {
        calls++;
        setTimeout(() => controller.abort(new Error("cancelled")), 5);
        return new Response(null, { status: 503 });
      });
      const request = new Request("https://example.com", {
        signal: source === "request" ? controller.signal : undefined,
      });
      await expect(
        fetchWithRetry(request, source === "init" ? { signal: controller.signal } : undefined, {
          signal: external.signal,
          baseDelayMs: 1000,
        }),
      ).rejects.toThrow("cancelled");
      expect(calls).toBe(1);
    }
  });

  test("idempotent: true overrides method-based default, letting a POST retry", async () => {
    let calls = 0;
    stubFetch(async () => {
      calls++;
      if (calls === 1) return new Response("nope", { status: 503 });
      return new Response("ok", { status: 200 });
    });

    const res = await fetchWithRetry(
      "https://example.com/graphql",
      { method: "POST", body: '{"query":"{ me { id } }"}' },
      { idempotent: true, baseDelayMs: 1, maxDelayMs: 2 },
    );
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
  });

  test("network errors retry for idempotent requests", async () => {
    let calls = 0;
    stubFetch(async () => {
      calls++;
      if (calls === 1) throw new TypeError("fetch failed");
      return new Response("ok", { status: 200 });
    });

    const res = await fetchWithRetry("https://example.com/", undefined, {
      baseDelayMs: 1,
      maxDelayMs: 2,
    });
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
  });

  test("network errors on non-idempotent requests bubble up immediately", async () => {
    let calls = 0;
    stubFetch(async () => {
      calls++;
      throw new TypeError("fetch failed");
    });

    await expect(
      fetchWithRetry(
        "https://example.com/charge",
        { method: "POST", body: "{}" },
        { retries: 3, baseDelayMs: 1, maxDelayMs: 2 },
      ),
    ).rejects.toMatchObject({ code: "NETWORK_UNREACHABLE", cause: new TypeError("fetch failed") });
    expect(calls).toBe(1);
  });

  test("a final network error names the host and what to check, keeping the cause", async () => {
    const root = new Error("Unable to connect. Is the computer able to access the url?");
    stubFetch(async () => {
      throw root;
    });
    const err = await fetchWithRetry("https://api.example.com/v1/x?token=hidden", undefined, {
      retries: 1,
      baseDelayMs: 1,
      maxDelayMs: 2,
    }).catch((error: unknown) => error);
    assert.ok(err instanceof StackError);
    expect(err.code).toBe("NETWORK_UNREACHABLE");
    expect(err.cause).toBe(root);
    const message = err.message;
    expect(message).toContain("Could not reach api.example.com.");
    expect(message).toContain("Check your internet connection, proxy or VPN, then retry.");
    expect(message).not.toContain("token=hidden");
    expect(message).not.toContain("Unable to connect");
    expect(message).not.toContain("may have reached it");
  });

  test("a failed POST warns that the request may have reached the provider", async () => {
    stubFetch(async () => {
      throw new TypeError("fetch failed");
    });
    const err = await fetchWithRetry("https://api.example.com/projects", {
      method: "POST",
    }).catch((error: unknown) => error);
    assert.ok(err instanceof StackError);
    expect(err.message).toContain("may have reached it");
    expect(err.message).toContain("provider dashboard");
  });

  test("custom retryOn is respected", async () => {
    let calls = 0;
    stubFetch(async () => {
      calls++;
      return new Response("teapot", { status: 418 });
    });

    const res = await fetchWithRetry("https://example.com/", undefined, {
      retries: 2,
      baseDelayMs: 1,
      maxDelayMs: 2,
      retryOn: (r) => r.status === 418,
    });
    expect(res.status).toBe(418);
    expect(calls).toBe(3); // initial + 2 retries
  });

  test("respects an external AbortSignal and stops mid-retry", async () => {
    let calls = 0;
    const controller = new AbortController();
    stubFetch(async () => {
      calls++;
      // Abort once we've made it past the initial try — the subsequent sleep
      // should be interrupted, not slept through.
      setTimeout(() => controller.abort(), 5);
      return new Response("slow", { status: 503 });
    });

    await expect(
      fetchWithRetry("https://example.com/", undefined, {
        retries: 5,
        baseDelayMs: 1000,
        maxDelayMs: 2000,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    // At least one call happened; we aborted before burning through all 5 retries.
    expect(calls).toBeGreaterThanOrEqual(1);
    expect(calls).toBeLessThan(6);
  });
});

describe("parseRetryAfter", () => {
  test("parses integer seconds", () => {
    expect(parseRetryAfter("5")).toBe(5000);
    expect(parseRetryAfter("0")).toBe(0);
  });

  test("returns undefined for empty / null", () => {
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("")).toBeUndefined();
    expect(parseRetryAfter("   ")).toBeUndefined();
  });

  test("parses HTTP-date form", () => {
    const future = new Date(Date.now() + 10_000).toUTCString();
    const parsed = parseRetryAfter(future);
    assert.ok(parsed !== undefined);
    // Allow drift from test overhead; we just need it to be in the right ballpark.
    expect(parsed).toBeGreaterThan(5_000);
    expect(parsed).toBeLessThanOrEqual(12_000);
  });

  test("HTTP-date in the past clamps to 0", () => {
    const past = new Date(Date.now() - 10_000).toUTCString();
    expect(parseRetryAfter(past)).toBe(0);
  });

  test("garbage input falls through to undefined", () => {
    expect(parseRetryAfter("not-a-date-or-number")).toBeUndefined();
  });
});

describe("fetchWithRetry abort handling", () => {
  test("a pre-aborted caller signal rejects without calling fetch", async () => {
    let calls = 0;
    stubFetch(async () => {
      calls++;
      return new Response("ok");
    });
    const ac = new AbortController();
    ac.abort();
    await expect(
      fetchWithRetry("https://x.test", undefined, { signal: ac.signal }),
    ).rejects.toThrow();
    expect(calls).toBe(0);
  });

  test("aborting during backoff stops the loop", async () => {
    let calls = 0;
    stubFetch(async () => {
      calls++;
      return new Response("busy", { status: 503 });
    });
    const ac = new AbortController();
    const p = fetchWithRetry("https://x.test", undefined, {
      signal: ac.signal,
      retries: 5,
      baseDelayMs: 10_000,
      maxDelayMs: 10_000,
    });
    setTimeout(() => ac.abort(), 20);
    await expect(p).rejects.toThrow();
    expect(calls).toBe(1);
  });

  test.each(["native", "fallback"])(
    "either signal cancels the request with %s signal merging",
    async (implementation) => {
      const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
      if (implementation === "fallback") {
        Object.defineProperty(AbortSignal, "any", { configurable: true, value: undefined });
      }

      try {
        for (const source of ["init", "caller"]) {
          const seen: RequestInit["signal"][] = [];
          stubFetch(async (_input, init) => {
            seen.push(init?.signal);
            return new Response("ok");
          });
          const init = new AbortController();
          const caller = new AbortController();
          await fetchWithRetry(
            "https://x.test",
            { signal: init.signal },
            { signal: caller.signal },
          );
          const [merged] = seen;
          assert.ok(merged);
          expect(merged.aborted).toBe(false);
          const controller = source === "init" ? init : caller;
          const reason = new Error(`${source} cancelled`);
          controller.abort(reason);
          expect(merged.aborted).toBe(true);
          expect(merged.reason).toBe(reason);
        }
      } finally {
        if (implementation === "fallback") {
          if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
          else Reflect.deleteProperty(AbortSignal, "any");
        }
      }
    },
  );
});
