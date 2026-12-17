import { describe, expect, test } from "bun:test";
import worker from "./worker.ts";

/**
 * Behavior contract of the telemetry ingest endpoint, observed only through
 * the public `fetch` surface. The CLI fire-and-forgets POST /v1/events when a
 * user has opted in, so the promises that matter are: a strict event shape
 * (extra keys are rejected so PII can't slip in), no submitted value echoed
 * back in an error, a body-size cap, CORS for the browser SDK path, and 202
 * with an empty body on accept.
 */

const ENDPOINT = "https://telemetry.test/v1/events";

const VALID_EVENT = {
  type: "command",
  command: "recommend",
  exitCode: 0,
  durationMs: 42,
  runId: "3f6f4b90-1e2f-4a5b-9c8d-7e6f5a4b3c2d",
  installId: "8b7c9d0e-1234-4abc-9def-0123456789ab",
  stackVersion: "0.3.16",
  platform: "darwin",
} as const;

function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return worker.fetch(
    new Request(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    {},
  );
}

function postRaw(body: string): Promise<Response> {
  return worker.fetch(
    new Request(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }),
    {},
  );
}

describe("routing and CORS", () => {
  test("OPTIONS preflight answers 204 with the allow headers, on any path", async () => {
    for (const path of ["/v1/events", "/anything"]) {
      const res = await worker.fetch(
        new Request(`https://telemetry.test${path}`, { method: "OPTIONS" }),
        {},
      );
      expect(res.status).toBe(204);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(res.headers.get("Access-Control-Allow-Methods")).toBe("POST, OPTIONS");
      expect(await res.text()).toBe("");
    }
  });

  test("GET /healthz answers ok for uptime probes", async () => {
    const res = await worker.fetch(new Request("https://telemetry.test/healthz"), {});
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(await res.text()).toBe("ok");
  });

  test("anything that is not POST /v1/events is a 404, including GET /v1/events", async () => {
    for (const req of [
      new Request("https://telemetry.test/v1/events"),
      new Request(ENDPOINT, { method: "PUT", body: "{}" }),
      new Request("https://telemetry.test/nope", { method: "POST", body: "{}" }),
      new Request("https://telemetry.test/v1/events/extra", { method: "POST", body: "{}" }),
    ]) {
      const res = await worker.fetch(req, {});
      expect(res.status).toBe(404);
    }
  });
});

describe("POST /v1/events", () => {
  test("accepts a well-formed command event with 202 and an empty body", async () => {
    const res = await post(VALID_EVENT);
    expect(res.status).toBe(202);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(await res.text()).toBe("");
  });

  test("accepts the error event type and edge exit codes", async () => {
    for (const event of [
      { ...VALID_EVENT, type: "error", exitCode: 1 },
      { ...VALID_EVENT, exitCode: -1 },
      { ...VALID_EVENT, command: "", durationMs: 0 },
    ]) {
      const res = await post(event);
      expect(res.status).toBe(202);
    }
  });

  test("rejects a body that is not JSON without echoing it", async () => {
    const res = await postRaw("this is not json {");
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain("bad json");
    expect(text).not.toContain("this is not json");
  });

  test.each([
    ["null", null],
    ["a string", "hello"],
    ["a number", 42],
    ["an array", [1, 2, 3]],
    ["an 8-element array", [0, 1, 2, 3, 4, 5, 6, 7]],
    ["an empty object", {}],
  ])("rejects %s", async (_label, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(await res.text()).toStartWith("invalid event: ");
  });

  test("rejects an event with an extra key — no silent PII capture", async () => {
    const res = await post({ ...VALID_EVENT, email: "user@example.test" });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain("invalid event");
    // The rejection never echoes submitted values back.
    expect(text).not.toContain("user@example.test");
  });

  test.each(Object.keys(VALID_EVENT))("rejects an event missing %s", async (key) => {
    const body = Object.fromEntries(Object.entries(VALID_EVENT).filter(([k]) => k !== key));
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("unexpected key count");
  });

  test("a renamed key reports the first missing required key", async () => {
    const { type: _dropped, ...rest } = VALID_EVENT;
    const res = await post({ ...rest, extra: "x" });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("missing key: type");
  });

  test.each([
    ["type", "metric"],
    ["type", 1],
    ["command", 7],
    ["command", "x".repeat(65)],
    ["exitCode", 1.5],
    ["exitCode", "0"],
    ["durationMs", -1],
    ["durationMs", 3_600_001],
    ["durationMs", "12"],
    ["runId", "not-a-uuid"],
    ["installId", "zz7c9d0e-1234-4abc-9def-0123456789ab"],
    ["stackVersion", "v".repeat(33)],
    ["stackVersion", 16],
    ["platform", "p".repeat(17)],
  ])("rejects a bad %s", async (key, value) => {
    const res = await post({ ...VALID_EVENT, [key]: value });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain(`invalid event: bad ${key}`);
    expect(text).not.toContain(String(value));
  });

  test("rejects an oversized payload by Content-Length before reading it", async () => {
    const res = await post(VALID_EVENT, { "content-length": "2049" });
    expect(res.status).toBe(413);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  test("error responses still carry CORS headers so browser callers can read them", async () => {
    const res = await post({ bogus: true });
    expect(res.status).toBe(400);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });
});
