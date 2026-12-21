import { describe, expect, test } from "bun:test";
import { PhantomTimeoutError, type StackConfig, StackError } from "@ashlr/stack-core";
import {
  type StatusCheck,
  buildStatusReport,
  loadStatus,
  runStatusChecks,
} from "@ashlr/stack-core/status";
import { statusLines } from "../commands/status.ts";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const fastOpts = { timeoutMs: 5_000, concurrency: 3 };

const config: StackConfig = {
  stack: { version: "1", project_id: "stk_test0001" },
  services: {
    supabase: {
      provider: "supabase",
      secrets: ["SUPABASE_URL", "SUPABASE_ANON_KEY"],
      resource_id: "abcd1234",
      region: "us-east-1",
      created_at: "2026-01-01T00:00:00.000Z",
      mcp: "supabase",
    },
    openai: {
      provider: "openai",
      secrets: ["OPENAI_API_KEY"],
      created_at: "2026-01-01T00:00:00.000Z",
    },
  },
  environments: [{ name: "dev", default: true }],
};

describe("runStatusChecks", () => {
  test("results stay in input order when checks finish out of order", async () => {
    const finished: string[] = [];
    const configGate = deferred();
    const phantomGate = deferred();
    const secretsGate = deferred();
    const checks: Array<StatusCheck<string>> = [
      {
        name: "config",
        run: async () => {
          await configGate.promise;
          finished.push("config");
          return "config-value";
        },
      },
      {
        name: "phantom",
        run: async () => {
          await phantomGate.promise;
          finished.push("phantom");
          return "phantom-value";
        },
      },
      {
        name: "secrets",
        run: async () => {
          await secretsGate.promise;
          finished.push("secrets");
          return "secrets-value";
        },
      },
    ];
    const pending = runStatusChecks(checks, fastOpts);
    phantomGate.resolve();
    await Promise.resolve();
    secretsGate.resolve();
    await Promise.resolve();
    configGate.resolve();
    const results = await pending;
    expect(finished).toEqual(["phantom", "secrets", "config"]);
    expect(results.map((result) => result.name)).toEqual(["config", "phantom", "secrets"]);
    expect(results.map((result) => (result.state === "ok" ? result.value : result.state))).toEqual([
      "config-value",
      "phantom-value",
      "secrets-value",
    ]);
  });

  test("a failing check is reported and the others still finish", async () => {
    const err = new Error("vault down");
    const results = await runStatusChecks<string | number>(
      [
        { name: "config", run: async () => "cfg" },
        {
          name: "phantom",
          run: async () => {
            throw err;
          },
        },
        { name: "secrets", run: async () => 2 },
      ],
      fastOpts,
    );
    expect(results.map((result) => result.name)).toEqual(["config", "phantom", "secrets"]);
    expect(results[0]).toEqual({ name: "config", state: "ok", value: "cfg" });
    expect(results[1]).toEqual({ name: "phantom", state: "error", error: err });
    expect(results[2]).toEqual({ name: "secrets", state: "ok", value: 2 });
  });

  test("a hanging check times out and does not drop the other results", async () => {
    const results = await runStatusChecks(
      [
        { name: "config", run: async () => "ok" },
        { name: "phantom", run: () => new Promise(() => {}) },
        { name: "secrets", run: async () => 3 },
      ],
      { timeoutMs: 40, concurrency: 3 },
    );
    expect(results.map((result) => result.name)).toEqual(["config", "phantom", "secrets"]);
    expect(results[0]).toMatchObject({ state: "ok", value: "ok" });
    expect(results[1]?.state).toBe("timeout");
    if (results[1]?.state === "timeout") {
      expect(results[1].error.checkName).toBe("phantom");
      expect(results[1].error.timeoutMs).toBe(40);
    }
    expect(results[2]).toMatchObject({ state: "ok", value: 3 });
  });

  test("at most `concurrency` checks run at once", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const gates = Array.from({ length: 6 }, () => deferred());
    const started = Array.from({ length: 6 }, () => deferred());
    const checks: Array<StatusCheck<number>> = Array.from({ length: 6 }, (_, index) => ({
      name: `check-${index}`,
      run: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        started[index]?.resolve();
        await gates[index]?.promise;
        inFlight -= 1;
        return index;
      },
    }));
    const pending = runStatusChecks(checks, { timeoutMs: 5_000, concurrency: 2 });
    for (let batch = 0; batch < 6; batch += 2) {
      await Promise.all([started[batch]?.promise, started[batch + 1]?.promise]);
      expect(inFlight).toBe(2);
      gates[batch]?.resolve();
      gates[batch + 1]?.resolve();
    }
    const results = await pending;
    expect(maxInFlight).toBe(2);
    expect(results.map((result) => (result.state === "ok" ? result.value : result.state))).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
  });
});

describe("loadStatus failure reporting", () => {
  test("rendered lines stay in a fixed order when checks finish out of order", async () => {
    const configGate = deferred();
    const phantomGate = deferred();
    const secretsGate = deferred();
    const pending = loadStatus(
      {
        hasConfig: () => true,
        readConfig: async () => {
          await configGate.promise;
          return config;
        },
        isPhantomInstalled: async () => {
          await phantomGate.promise;
          return true;
        },
        countSecrets: async () => {
          await secretsGate.promise;
          return 2;
        },
      },
      fastOpts,
    );
    phantomGate.resolve();
    await Promise.resolve();
    secretsGate.resolve();
    await Promise.resolve();
    configGate.resolve();
    const loaded = await pending;
    const text = statusLines(loaded).join("\n");
    const toml = text.indexOf(".stack.toml");
    const phantom = text.indexOf("phantom");
    const services = text.indexOf("services");
    const supabase = text.indexOf("supabase");
    const openai = text.indexOf("openai");
    expect(toml).toBeGreaterThan(-1);
    expect(toml).toBeLessThan(phantom);
    expect(phantom).toBeLessThan(services);
    expect(services).toBeLessThan(supabase);
    expect(supabase).toBeLessThan(openai);
    expect(text).toContain("stk_test0001");
    expect(text).toContain("2 secrets in vault");
    expect(text).toContain("2 configured");
    expect(text).toContain("abcd1234");
  });

  test("a failing phantom check is reported as not installed", async () => {
    const loaded = await loadStatus(
      {
        hasConfig: () => false,
        readConfig: async () => {
          throw new Error("should not read");
        },
        isPhantomInstalled: async () => {
          throw new Error("enoent");
        },
        countSecrets: async () => 5,
      },
      fastOpts,
    );
    expect(loaded.phantomInstalled).toBe(false);
    expect(loaded.secretCount).toBeNull();
    expect(statusLines(loaded).join("\n")).toContain("not installed");
    expect(
      buildStatusReport({
        config: loaded.config,
        phantomInstalled: loaded.phantomInstalled,
        secretCount: loaded.secretCount,
      }).phantom,
    ).toEqual({ installed: false, secret_count: null });
  });

  test("a failing secrets check is reported as an unreadable vault", async () => {
    const loaded = await loadStatus(
      {
        hasConfig: () => true,
        readConfig: async () => config,
        isPhantomInstalled: async () => true,
        countSecrets: async () => {
          throw new Error("vault down");
        },
      },
      fastOpts,
    );
    expect(loaded.phantomInstalled).toBe(true);
    expect(loaded.secretCount).toBeNull();
    expect(statusLines(loaded).join("\n")).toContain("0 secrets in vault");
    expect(
      buildStatusReport({
        config: loaded.config,
        phantomInstalled: loaded.phantomInstalled,
        secretCount: loaded.secretCount,
      }).phantom,
    ).toEqual({ installed: true, secret_count: null });
  });

  test("a failing config check still throws the original error", async () => {
    const err = new Error("invalid toml");
    await expect(
      loadStatus(
        {
          hasConfig: () => true,
          readConfig: async () => {
            throw err;
          },
          isPhantomInstalled: async () => true,
          countSecrets: async () => 1,
        },
        fastOpts,
      ),
    ).rejects.toBe(err);
  });

  test("a hanging phantom version probe is shown as timed out, not as not installed", async () => {
    const loaded = await loadStatus(
      {
        hasConfig: () => true,
        readConfig: async () => config,
        isPhantomInstalled: () => new Promise(() => {}),
        countSecrets: () => new Promise(() => {}),
      },
      { timeoutMs: 40, concurrency: 3 },
    );
    expect(loaded.config?.stack.project_id).toBe("stk_test0001");
    expect(loaded.phantomInstalled).toBe(false);
    expect(loaded.installedError).toBe("timeout");
    expect(loaded.secretCount).toBeNull();
    const text = statusLines(loaded).join("\n");
    expect(text).toContain("unknown (timed out after 2s)");
    expect(text).not.toContain("not installed");
    const report = buildStatusReport({
      config: loaded.config,
      phantomInstalled: loaded.phantomInstalled,
      secretCount: loaded.secretCount,
      installedError: loaded.installedError,
    });
    expect(report.phantom).toEqual({
      installed: false,
      secret_count: null,
      installed_error: "timeout",
    });
  });

  test("a slow version probe with a vault that answers counts Phantom as installed", async () => {
    const loaded = await loadStatus(
      {
        hasConfig: () => false,
        readConfig: async () => config,
        isPhantomInstalled: async () => "timeout",
        countSecrets: async () => 3,
      },
      fastOpts,
    );
    expect(loaded.phantomInstalled).toBe(true);
    expect(loaded.installedError).toBeUndefined();
    expect(loaded.secretCount).toBe(3);
  });

  test("a vault read timeout keeps secret_count null and marks it timeout", async () => {
    const loaded = await loadStatus(
      {
        hasConfig: () => false,
        readConfig: async () => config,
        isPhantomInstalled: async () => true,
        countSecrets: () => new Promise(() => {}),
      },
      { timeoutMs: 40, concurrency: 3 },
    );
    expect(loaded.secretCount).toBeNull();
    expect(loaded.secretCountError).toBe("timeout");
    expect(statusLines(loaded).join("\n")).toContain("vault count unknown (timed out after 2s)");
    const report = buildStatusReport({
      config: undefined,
      phantomInstalled: true,
      secretCount: null,
      secretCountError: "timeout",
    });
    expect(report.phantom).toEqual({
      installed: true,
      secret_count: null,
      secret_count_error: "timeout",
    });
  });

  test("a PhantomTimeoutError from the vault list is classified as timeout", async () => {
    const loaded = await loadStatus(
      {
        hasConfig: () => false,
        readConfig: async () => config,
        isPhantomInstalled: async () => true,
        countSecrets: async () => {
          throw new PhantomTimeoutError(["list"], 40);
        },
      },
      fastOpts,
    );
    expect(loaded.secretCountError).toBe("timeout");
  });

  test("a thrown vault error stays an error with the old human line", async () => {
    const loaded = await loadStatus(
      {
        hasConfig: () => false,
        readConfig: async () => config,
        isPhantomInstalled: async () => true,
        countSecrets: async () => {
          throw new StackError("PHANTOM_METADATA_UNAVAILABLE", "inventory unavailable");
        },
      },
      fastOpts,
    );
    expect(loaded.secretCount).toBeNull();
    expect(loaded.secretCountError).toBe("error");
    const text = statusLines(loaded).join("\n");
    expect(text).toContain("0 secrets in vault");
    expect(text).not.toContain("timed out");
  });

  test("a vault parse failure is an error, not a timeout", async () => {
    const loaded = await loadStatus(
      {
        hasConfig: () => false,
        readConfig: async () => config,
        isPhantomInstalled: async () => true,
        countSecrets: async () => {
          throw new StackError(
            "PHANTOM_OUTPUT_UNRECOGNIZED",
            "phantom list --json did not return JSON",
          );
        },
      },
      fastOpts,
    );
    expect(loaded.secretCountError).toBe("error");
  });

  test("a normal report has no error fields", async () => {
    const loaded = await loadStatus(
      {
        hasConfig: () => true,
        readConfig: async () => config,
        isPhantomInstalled: async () => true,
        countSecrets: async () => 2,
      },
      fastOpts,
    );
    expect(loaded.secretCountError).toBeUndefined();
    expect(loaded.installedError).toBeUndefined();
    const report = buildStatusReport({
      config: loaded.config,
      phantomInstalled: loaded.phantomInstalled,
      secretCount: loaded.secretCount,
    });
    expect(report.phantom).toEqual({ installed: true, secret_count: 2 });
  });

  test("a slow config read is waited for, not timed out", async () => {
    const loaded = await loadStatus(
      {
        hasConfig: () => true,
        readConfig: async () => {
          await delay(120);
          return config;
        },
        isPhantomInstalled: async () => true,
        countSecrets: async () => 1,
      },
      { timeoutMs: 40, concurrency: 3 },
    );
    expect(loaded.config?.stack.project_id).toBe("stk_test0001");
    expect(loaded.secretCount).toBe(1);
  });
});

describe("runStatusChecks edge cases", () => {
  test("a nonsensical concurrency still runs every check", async () => {
    for (const concurrency of [0, -4, Number.NaN, Number.POSITIVE_INFINITY]) {
      const results = await runStatusChecks([{ name: "x", run: async () => 1 }], {
        timeoutMs: 5_000,
        concurrency,
      });
      expect(results).toEqual([{ name: "x", state: "ok", value: 1 }]);
    }
  });

  test("no checks is an empty result", async () => {
    expect(await runStatusChecks([], fastOpts)).toEqual([]);
  });

  test("a check that throws before returning a promise is an error result, not a crash", async () => {
    const err = new Error("sync");
    const results = await runStatusChecks<number>(
      [
        {
          name: "sync-throw",
          run: () => {
            throw err;
          },
        },
        { name: "ok", run: async () => 1 },
      ],
      fastOpts,
    );
    expect(results).toEqual([
      { name: "sync-throw", state: "error", error: err },
      { name: "ok", state: "ok", value: 1 },
    ]);
  });
});
