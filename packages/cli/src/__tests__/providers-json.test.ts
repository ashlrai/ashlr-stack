import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { listProviderNames } from "@ashlr/stack-core/providers";
import { PROVIDER_CATEGORY_NAMES } from "@ashlr/stack-core/reports";
import { CLI_ENTRY, tmpDirs } from "./_cli.ts";

/**
 * The machine contract of `stack providers --json` — the first command the
 * agent guidance tells callers to run (`npx -y @ashlr/stack stack providers
 * --json`). Human formatting is pinned in user-commands-behavior.test.ts;
 * this pins the v1 payload shape, the category filter, and the error paths
 * an agent sees when it guesses a category wrong.
 */

const newTmp = tmpDirs();

function providers(args: string[], cwd = newTmp("stack-providers-")) {
  const r = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      NO_COLOR: "1",
      CI: "1",
      STACK_NO_UPDATE_CHECK: "1",
    },
    timeout: 20_000,
  });
  return {
    code: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    out: `${r.stdout}${r.stderr}`,
  };
}

describe("stack providers --json", () => {
  test("emits exactly one ashlr.stack.providers/v1 object listing the whole registry", () => {
    const r = providers(["providers", "--json"]);
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout.trim());
    expect(report.schema).toBe("ashlr.stack.providers/v1");
    expect(report.category).toBeNull();
    const names = listProviderNames();
    // `total` counts registry names: cataloged rows land in `providers`,
    // names without catalog metadata land in `unavailable`.
    expect(report.total).toBe(names.length);
    expect(report.providers.length + report.unavailable.length).toBe(report.total);
    expect(report.providers.map((p: { name: string }) => p.name)).toEqual(
      names.filter((n) => !report.unavailable.includes(n)),
    );
    for (const row of report.providers) {
      expect(Object.keys(row).sort()).toEqual(
        ["authKind", "category", "displayName", "docs", "name"].sort(),
      );
      expect(row.displayName).toBeTruthy();
      expect(row.authKind).toBeTruthy();
      expect(PROVIDER_CATEGORY_NAMES).toContain(row.category);
      expect(row.docs === null || /^https:\/\//.test(row.docs)).toBe(true);
    }
  });

  test("--category <name> --json scopes the payload to that category, ignoring case", () => {
    const r = providers(["providers", "--category", "DataBase", "--json"]);
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout.trim());
    expect(report.schema).toBe("ashlr.stack.providers/v1");
    expect(report.category).toBe("database");
    expect(report.providers.length).toBeGreaterThan(0);
    expect(report.total).toBe(report.providers.length);
    expect(report.providers.every((p: { category: string }) => p.category === "database")).toBe(
      true,
    );
    // A provider without catalog data has no known category, so it is still
    // listed rather than silently claimed to be in the category.
    expect(Array.isArray(report.unavailable)).toBe(true);
  });

  test("an unknown category prints one { error } object and exits 1", () => {
    const r = providers(["providers", "--category", "not-a-category", "--json"]);
    expect(r.code).toBe(1);
    const parsed = JSON.parse(r.stdout.trim());
    expect(Object.keys(parsed).sort()).toEqual(["error", "schema"]);
    expect(parsed.error).toContain('Unknown category "not-a-category"');
    for (const c of PROVIDER_CATEGORY_NAMES) expect(parsed.error).toContain(c);
    // The JSON contract leaves stdout parseable; no usage text or listing.
    expect(r.stdout).not.toContain("providers total");
  });

  test("a near-miss category gets a Did-you-mean hint in the error", () => {
    const r = providers(["providers", "--category", "databases", "--json"]);
    expect(r.code).toBe(1);
    const parsed = JSON.parse(r.stdout.trim());
    expect(parsed.error).toContain("Did you mean database?");
  });

  test("an unknown category without --json exits non-zero and names every choice", () => {
    const r = providers(["providers", "--category", "not-a-category"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('Unknown category "not-a-category"');
    expect(r.out).toContain("database");
    expect(r.stdout).not.toContain("providers total");
  });
});
