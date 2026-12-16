/**
 * upgrade command tests
 *
 * Exercises command behavior with a mocked registry. Version comparison
 * (`isNewer`) is shared with the update check and tested there.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";

import { runUpgrade } from "../commands/upgrade.ts";

afterEach(() => {
  mock.restore();
});

describe("upgrade command execution", () => {
  async function exercise(
    options: { apply?: boolean; dryRun?: boolean },
    version = "9.9.9",
    failure = false,
  ) {
    const origFetch = globalThis.fetch;
    const origWrite = process.stdout.write;
    const origExit = process.exitCode;
    let output = "";
    const install = mock(async (current: string, latest: string) => {
      if (failure) throw new Error("Upgrade failed; previous version restored.");
      return { status: "upgraded" as const, current, latest };
    });
    globalThis.fetch = mock(
      async () => new Response(JSON.stringify({ version })),
    ) as unknown as typeof fetch;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      output += String(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      await runUpgrade({ ...options, json: true }, "0.2.0", install);
      return { body: JSON.parse(output), calls: install.mock.calls.length, exit: process.exitCode };
    } finally {
      globalThis.fetch = origFetch;
      process.stdout.write = origWrite;
      process.exitCode = origExit ?? 0;
    }
  }

  test("dry-run overrides apply and never installs", async () => {
    const result = await exercise({ apply: true, dryRun: true });
    expect(result.calls).toBe(0);
    expect(result.body.status).toBe("update_available");
  });
  test("default mode only prints an install hint", async () => {
    const result = await exercise({});
    expect(result.calls).toBe(0);
    expect(result.body.install).toContain("@9.9.9");
  });
  test("apply installs and reports success", async () => {
    const result = await exercise({ apply: true });
    expect(result.calls).toBe(1);
    expect(result.body.status).toBe("upgraded");
  });
  test("README JSON statuses cover both check-only and successful apply reports", async () => {
    const readme = readFileSync(new URL("../../../../README.md", import.meta.url), "utf8");
    const statuses = readme.match(/^\| `stack upgrade --json` \|[^\n]*?`status` \(([^)]+)\)/m);
    expect(statuses).not.toBeNull();
    const documented = [...statuses![1].matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
    const reports = [];
    for (const version of ["0.2.0", "9.9.9", "0.1.0"])
      reports.push((await exercise({}, version)).body);
    reports.push((await exercise({ apply: true })).body);
    expect(documented).toEqual(reports.map((report) => report.status));
    expect(reports.at(-1)).toMatchObject({ current: "0.2.0", latest: "9.9.9", install: null });
  });
  test("up-to-date and ahead installs are untouched", async () => {
    for (const version of ["0.2.0", "0.1.0"]) {
      expect((await exercise({ apply: true }, version)).calls).toBe(0);
    }
  });
  test("invalid registry version is rejected before mutation", async () => {
    const result = await exercise({ apply: true }, "../../malicious");
    expect(result.calls).toBe(0);
    expect(result.exit).toBe(1);
  });
  test("rollback is reported as failure rather than successful upgrade", async () => {
    const result = await exercise({ apply: true }, "9.9.9", true);
    expect(result.exit).toBe(1);
    expect(result.body.error).toContain("restored");
  });
});

describe("stack upgrade --json", () => {
  test("buildUpgradeReport names the status and the install command", async () => {
    const { buildUpgradeReport } = await import("../commands/upgrade.ts");
    expect(buildUpgradeReport("0.2.0", "0.3.0")).toEqual({
      schema: "ashlr.stack.upgrade/v1",
      package: "@ashlr/stack",
      current: "0.2.0",
      latest: "0.3.0",
      status: "update_available",
      install: "bun add -g @ashlr/stack@0.3.0",
    });
    expect(buildUpgradeReport("0.3.0", "0.3.0").status).toBe("up_to_date");
    expect(buildUpgradeReport("0.3.0", "0.3.0").install).toBeNull();
    expect(buildUpgradeReport("0.4.0", "0.3.0").status).toBe("ahead");
  });

  async function capture(run: () => Promise<void>): Promise<string> {
    let out = "";
    const orig = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      await run();
    } finally {
      process.stdout.write = orig;
    }
    return out;
  }

  test("prints one JSON report from the registry answer", async () => {
    const { runUpgrade } = await import("../commands/upgrade.ts");
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ version: "9.9.9" }))) as unknown as typeof fetch;
    try {
      const report = JSON.parse(await capture(() => runUpgrade({ json: true }, "0.2.0")));
      expect(report.status).toBe("update_available");
      expect(report.latest).toBe("9.9.9");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("an unreachable registry fails without throwing out of the command", async () => {
    const origFetch = globalThis.fetch;
    const origExit = process.exitCode;
    globalThis.fetch = mock(async () => {
      throw new Error("network unavailable");
    }) as unknown as typeof fetch;
    try {
      const body = JSON.parse(await capture(() => runUpgrade({ json: true }, "0.2.0")));
      expect(body.error).toStartWith("Could not reach the npm registry (network unavailable).");
      expect(body.error).toContain("Nothing was installed.");
      expect(body.error).toContain("run `stack upgrade` again");
      expect(process.exitCode).toBe(1);
    } finally {
      globalThis.fetch = origFetch;
      process.exitCode = origExit ?? 0;
    }
  });

  test("a non-JSON registry body is an actionable error, not a parse trace", async () => {
    const { runUpgrade } = await import("../commands/upgrade.ts");
    const origFetch = globalThis.fetch;
    const origExit = process.exitCode;
    globalThis.fetch = (async () =>
      new Response("<html>captive portal</html>")) as unknown as typeof fetch;
    try {
      const body = JSON.parse(await capture(() => runUpgrade({ json: true }, "0.2.0")));
      expect(body.error).toStartWith("npm registry response missing a valid stable version field.");
      expect(body.error).toContain("run `stack upgrade` again");
      expect(process.exitCode).toBe(1);
    } finally {
      globalThis.fetch = origFetch;
      process.exitCode = origExit ?? 0;
    }
  });

  test("a registry failure is a JSON error with exit 1", async () => {
    const { runUpgrade } = await import("../commands/upgrade.ts");
    const origFetch = globalThis.fetch;
    const origExit = process.exitCode;
    globalThis.fetch = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    try {
      const body = JSON.parse(await capture(() => runUpgrade({ json: true }, "0.2.0")));
      expect(body.current).toBe("0.2.0");
      expect(body.error).toStartWith("npm registry returned 503.");
      expect(body.error).toContain("`npm view @ashlr/stack version`");
      expect(process.exitCode).toBe(1);
    } finally {
      globalThis.fetch = origFetch;
      process.exitCode = origExit ?? 0;
    }
  });
});
