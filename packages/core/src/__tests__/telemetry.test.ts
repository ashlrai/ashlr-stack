/**
 * Telemetry module tests.
 *
 * Strategy: use __setConfigDirForTesting() to redirect all config I/O to a
 * temp directory, bypassing the real ~/.ashlr/stack/config.json entirely.
 * Tests write/delete the temp config file directly between runs.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  __setConfigDirForTesting,
  disable as disableTelemetry,
  emit,
  enable as enableTelemetry,
  isEnabled,
} from "../telemetry.ts";

// ---------------------------------------------------------------------------
// Per-run OS temp config dir wired before any test runs
// ---------------------------------------------------------------------------

let tmpRoot: string;
let tmpConfigDir: string;
let tmpConfigPath: string;
let realFetch: typeof fetch;
let savedTelemetry: string | undefined;
let savedEndpoint: string | undefined;
let inFlightFetches: Promise<unknown>[] = [];

async function writeCfg(cfg: object): Promise<void> {
  await mkdir(tmpConfigDir, { recursive: true });
  await writeFile(tmpConfigPath, JSON.stringify(cfg, null, 2), "utf-8");
}

async function deleteCfg(): Promise<void> {
  await rm(tmpConfigPath, { force: true });
}

function stubFetch(impl: (url: string, init?: RequestInit) => Promise<Response>): void {
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    const p = impl(url, init);
    inFlightFetches.push(p);
    return p;
  }) as unknown as typeof fetch;
}

async function flushFetches(): Promise<void> {
  const pending = inFlightFetches.splice(0);
  if (pending.length > 0) await Promise.allSettled(pending);
  await Promise.resolve();
}

beforeAll(async () => {
  tmpRoot = mkdtempSync(join(tmpdir(), "stack-telemetry-"));
  tmpConfigDir = join(tmpRoot, ".ashlr", "stack");
  tmpConfigPath = join(tmpConfigDir, "config.json");
  await mkdir(tmpConfigDir, { recursive: true });
  __setConfigDirForTesting(tmpConfigDir);
  realFetch = globalThis.fetch;
});

afterAll(async () => {
  __setConfigDirForTesting(undefined);
  globalThis.fetch = realFetch;
  await rm(tmpRoot, { recursive: true, force: true });
});

beforeEach(async () => {
  inFlightFetches = [];
  savedTelemetry = process.env.STACK_TELEMETRY;
  savedEndpoint = process.env.STACK_TELEMETRY_ENDPOINT;
  await deleteCfg();
  globalThis.fetch = realFetch;
  Reflect.deleteProperty(process.env, "STACK_TELEMETRY");
  Reflect.deleteProperty(process.env, "STACK_TELEMETRY_ENDPOINT");
});

afterEach(async () => {
  await flushFetches();
  globalThis.fetch = realFetch;
  if (savedTelemetry === undefined) Reflect.deleteProperty(process.env, "STACK_TELEMETRY");
  else process.env.STACK_TELEMETRY = savedTelemetry;
  if (savedEndpoint === undefined) Reflect.deleteProperty(process.env, "STACK_TELEMETRY_ENDPOINT");
  else process.env.STACK_TELEMETRY_ENDPOINT = savedEndpoint;
});

// ---------------------------------------------------------------------------
// 1. emit when disabled is a no-op (fetch never called)
// ---------------------------------------------------------------------------

describe("emit when disabled", () => {
  test("fetch is never called when config.enabled = false", async () => {
    await writeCfg({ enabled: false, installId: "test-id-disabled" });

    let fetchCalled = false;
    stubFetch(async () => {
      fetchCalled = true;
      return new Response("ok", { status: 200 });
    });

    await emit({ type: "command", command: "add", exitCode: 0, durationMs: 100 });
    await flushFetches();
    expect(fetchCalled).toBe(false);
  });

  test("fetch is never called when no config file exists", async () => {
    let fetchCalled = false;
    stubFetch(async () => {
      fetchCalled = true;
      return new Response("ok", { status: 200 });
    });

    await emit({ type: "command", command: "scan" });
    await flushFetches();
    expect(fetchCalled).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. emit when enabled POSTs with expected payload
// ---------------------------------------------------------------------------

describe("emit when enabled", () => {
  test("POSTs JSON with correct shape when STACK_TELEMETRY_ENDPOINT is set", async () => {
    await writeCfg({ enabled: true, installId: "fixed-install-id" });
    process.env.STACK_TELEMETRY_ENDPOINT = "https://example.com/v1/events";

    let capturedBody: unknown;
    let capturedUrl: string | undefined;
    stubFetch(async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedBody = JSON.parse(init?.body as string);
      return new Response("ok", { status: 200 });
    });

    await emit({ type: "command", command: "add", exitCode: 0, durationMs: 42 });
    await flushFetches();

    expect(capturedUrl).toBe("https://example.com/v1/events");
    const body = capturedBody as Record<string, unknown>;
    expect(body.type).toBe("command");
    expect(body.command).toBe("add");
    expect(body.exitCode).toBe(0);
    expect(body.durationMs).toBe(42);
    expect(body.installId).toBe("fixed-install-id");
    expect(typeof body.runId).toBe("string");
    expect(body.platform).toBeDefined();
    expect(body.stackVersion).toBeDefined();
  });

  test("fetch is never called when enabled but no endpoint configured", async () => {
    await writeCfg({ enabled: true, installId: "no-endpoint-id" });
    // Neither STACK_TELEMETRY_ENDPOINT nor config.endpoint is set.

    let fetchCalled = false;
    stubFetch(async () => {
      fetchCalled = true;
      return new Response("ok", { status: 200 });
    });

    await emit({ type: "command", command: "add", exitCode: 0, durationMs: 10 });
    await flushFetches();
    expect(fetchCalled).toBe(false);
  });

  test("config.endpoint is used when STACK_TELEMETRY_ENDPOINT is not set", async () => {
    await writeCfg({
      enabled: true,
      installId: "cfg-endpoint-id",
      endpoint: "https://self-hosted.example.com/events",
    });

    let capturedUrl: string | undefined;
    stubFetch(async (url: string) => {
      capturedUrl = url;
      return new Response("ok", { status: 200 });
    });

    await emit({ type: "command", command: "scan" });
    await flushFetches();
    expect(capturedUrl).toBe("https://self-hosted.example.com/events");
  });
});

// ---------------------------------------------------------------------------
// 3. STACK_TELEMETRY=0 overrides to disabled
// ---------------------------------------------------------------------------

describe("STACK_TELEMETRY env var", () => {
  test("STACK_TELEMETRY=0 prevents emit even when config.enabled = true", async () => {
    await writeCfg({ enabled: true, installId: "env-off-test" });
    process.env.STACK_TELEMETRY = "0";

    let fetchCalled = false;
    stubFetch(async () => {
      fetchCalled = true;
      return new Response("ok", { status: 200 });
    });

    await emit({ type: "command", command: "scan" });
    await flushFetches();
    expect(fetchCalled).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // 4. STACK_TELEMETRY=1 without prior opt-in stays disabled
  // ---------------------------------------------------------------------------

  test("STACK_TELEMETRY=1 alone does not enable telemetry (no prior opt-in)", async () => {
    await writeCfg({ enabled: false, installId: "env-on-test" });
    process.env.STACK_TELEMETRY = "1";

    let fetchCalled = false;
    stubFetch(async () => {
      fetchCalled = true;
      return new Response("ok", { status: 200 });
    });

    // isEnabled() must return false — env=1 is not a substitute for opt-in.
    expect(await isEnabled()).toBe(false);

    await emit({ type: "command", command: "add" });
    await flushFetches();
    expect(fetchCalled).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 5. emit with fetch throwing → no error propagated
// ---------------------------------------------------------------------------

describe("emit error swallowing", () => {
  test("network error does not propagate to the caller", async () => {
    await writeCfg({ enabled: true, installId: "throw-test-id" });
    process.env.STACK_TELEMETRY_ENDPOINT = "https://example.com/v1/events";
    stubFetch(async () => {
      throw new Error("network failure");
    });

    await expect(
      emit({ type: "error", command: "add", exitCode: 1, durationMs: 5 }),
    ).resolves.toBeUndefined();

    await flushFetches();
  });
});

// ---------------------------------------------------------------------------
// 6. installId persists across calls
// ---------------------------------------------------------------------------

describe("installId persistence", () => {
  test("same installId is emitted on every call", async () => {
    await writeCfg({ enabled: true, installId: "persisted-id-123" });
    process.env.STACK_TELEMETRY_ENDPOINT = "https://example.com/v1/events";

    const ids: string[] = [];
    stubFetch(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string) as Record<string, unknown>;
      ids.push(body.installId as string);
      return new Response("ok", { status: 200 });
    });

    await emit({ type: "command", command: "add" });
    await emit({ type: "command", command: "scan" });
    await flushFetches();

    expect(ids.length).toBe(2);
    expect(ids[0]).toBe("persisted-id-123");
    expect(ids[1]).toBe("persisted-id-123");
  });
});

// ---------------------------------------------------------------------------
// 7. No path/cwd/project in the emitted payload
// ---------------------------------------------------------------------------

describe("privacy: banned fields absent from payload", () => {
  const BANNED_KEYS = [
    "cwd",
    "projectName",
    "project_name",
    "project",
    "provider",
    "providerName",
    "secret",
    "secretValue",
    "secretKey",
    "envValue",
    "homePath",
    "home",
    "stackToml",
    "stack_toml",
  ];

  test("emitted payload contains none of the banned keys", async () => {
    await writeCfg({ enabled: true, installId: "privacy-test-id" });
    process.env.STACK_TELEMETRY_ENDPOINT = "https://example.com/v1/events";

    let capturedBody: Record<string, unknown> = {};
    stubFetch(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
      return new Response("ok", { status: 200 });
    });

    await emit({ type: "command", command: "add", exitCode: 0, durationMs: 10 });
    await flushFetches();

    for (const key of BANNED_KEYS) {
      expect(Object.prototype.hasOwnProperty.call(capturedBody, key)).toBe(false);
    }
  });

  test("installId is a UUID (no path segments)", async () => {
    await writeCfg({ enabled: true, installId: crypto.randomUUID() });
    process.env.STACK_TELEMETRY_ENDPOINT = "https://example.com/v1/events";

    let capturedBody: Record<string, unknown> = {};
    stubFetch(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
      return new Response("ok", { status: 200 });
    });

    await emit({ type: "command", command: "scan" });
    await flushFetches();

    const installId = capturedBody.installId as string;
    expect(installId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(installId).not.toContain("/");
    expect(installId).not.toContain("\\");
  });
});

// ---------------------------------------------------------------------------
// 8. isEnabled reflects stored config
// ---------------------------------------------------------------------------

describe("isEnabled", () => {
  test("returns false when no config file exists", async () => {
    expect(await isEnabled()).toBe(false);
  });

  test("returns true when config.enabled = true", async () => {
    await writeCfg({ enabled: true, installId: "check-id" });
    expect(await isEnabled()).toBe(true);
  });

  test("returns false when STACK_TELEMETRY=0 even if enabled=true", async () => {
    await writeCfg({ enabled: true, installId: "check-id" });
    process.env.STACK_TELEMETRY = "0";
    expect(await isEnabled()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 9. disable() and enable() round-trip
// ---------------------------------------------------------------------------

describe("disable / enable", () => {
  test("disable() writes enabled=false", async () => {
    await writeCfg({ enabled: true, installId: "round-trip-id" });
    await disableTelemetry();
    expect(await isEnabled()).toBe(false);
  });

  test("enable() writes enabled=true and creates installId if missing", async () => {
    await writeCfg({ enabled: false });
    await enableTelemetry();
    expect(await isEnabled()).toBe(true);

    const raw = await readFile(tmpConfigPath, "utf-8");
    const cfg = JSON.parse(raw) as { installId?: string };
    expect(cfg.installId).toBeDefined();
    expect(cfg.installId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });
});

// ---------------------------------------------------------------------------
// 10. Payload version, hand-edited config and unreadable config
// ---------------------------------------------------------------------------

describe("emit payload and config edge cases", () => {
  async function captureOne(event: Parameters<typeof emit>[0]): Promise<Record<string, unknown>[]> {
    const bodies: Record<string, unknown>[] = [];
    stubFetch(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return new Response("ok", { status: 200 });
    });
    await emit(event);
    await flushFetches();
    return bodies;
  }

  test("stackVersion is the version the CLI passes, and 'unknown' rather than a stale guess", async () => {
    await writeCfg({ enabled: true, installId: "version-id" });
    process.env.STACK_TELEMETRY_ENDPOINT = "https://example.com/v1/events";
    const [withVersion] = await captureOne({
      type: "command",
      command: "scan",
      stackVersion: "9.8.7",
    });
    expect(withVersion?.stackVersion).toBe("9.8.7");
    const [withoutVersion] = await captureOne({ type: "command", command: "scan" });
    expect(withoutVersion?.stackVersion).toBe("unknown");
  });

  test("an opted-in config with no installId gets one minted, persisted and reused", async () => {
    await writeCfg({ enabled: true });
    process.env.STACK_TELEMETRY_ENDPOINT = "https://example.com/v1/events";
    const [first] = await captureOne({ type: "command", command: "add" });
    const [second] = await captureOne({ type: "command", command: "add" });
    expect(first?.installId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(second?.installId).toBe(first?.installId);
    const stored = JSON.parse(await readFile(tmpConfigPath, "utf-8")) as Record<string, unknown>;
    expect(stored).toEqual({ enabled: true, installId: first?.installId });
  });

  test("an unreadable config counts as not opted in and is never sent from", async () => {
    await mkdir(tmpConfigDir, { recursive: true });
    await writeFile(tmpConfigPath, "{ not json", "utf-8");
    process.env.STACK_TELEMETRY_ENDPOINT = "https://example.com/v1/events";
    expect(await isEnabled()).toBe(false);
    expect(await captureOne({ type: "command", command: "add" })).toEqual([]);
  });
});
