import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Harness, setupFakePhantom } from "../../../core/src/__tests__/_harness.ts";
import { readConfig } from "../../../core/src/config.ts";
import { tmpDirs } from "./_cli.ts";
import { type ProviderStubs, STUB_SECRET_VALUE, runWithStubs } from "./_stub-providers.ts";

/**
 * `stack templates apply` run to completion without a terminal: the project
 * it seeds, which services it adds or skips, and the exit code.
 */

const TEMPLATE = "nextjs-supabase-posthog";
const APPLY = ["templates", "apply", TEMPLATE];
const BOTH: ProviderStubs = { supabase: {}, posthog: {} };

const newTmp = tmpDirs();

let h: Harness;
let dir: string;

beforeEach(() => {
  h = setupFakePhantom();
  dir = newTmp("stack-templates-apply-");
});

afterEach(() => h.cleanup());

const vault = (): Record<string, string> => JSON.parse(readFileSync(h.vaultPath, "utf8"));

describe("stack templates apply (no terminal)", () => {
  test("in an empty directory it seeds the project and adds every service", async () => {
    const { code, out } = runWithStubs(BOTH, APPLY, dir);

    expect(code).toBe(0);
    expect(out).toContain("2 added, 0 skipped.");
    expect(out).not.toContain(STUB_SECRET_VALUE);

    const config = await readConfig(dir);
    expect(config.stack.template).toBe(TEMPLATE);
    expect(config.stack.project_id).toMatch(/^stk_[0-9a-f]{12}$/);
    expect(config.environments.map((e) => e.name)).toContain("dev");
    expect(Object.keys(config.services).sort()).toEqual(["posthog", "supabase"]);
    expect(config.services.supabase.resource_id).toBe("supabase-res-1");
    expect(Object.keys(vault()).sort()).toEqual(["POSTHOG_API_KEY", "SUPABASE_API_KEY"]);
    // Instance data stays out of the committed file.
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).not.toContain("supabase-res-1");
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain(".stack.local.toml");
  });

  test("a second run skips what is already in the stack and stores nothing new", async () => {
    expect(runWithStubs(BOTH, APPLY, dir).code).toBe(0);
    const before = await readConfig(dir);
    const adds = h.callsTo("add").length;

    const { code, out } = runWithStubs(BOTH, APPLY, dir);

    expect(code).toBe(0);
    expect(out).toContain("0 added, 2 skipped.");
    expect(await readConfig(dir)).toEqual(before);
    expect(h.callsTo("add").length).toBe(adds);
  });

  test("a provider already used by a differently named service is skipped, not added twice", async () => {
    writeFileSync(
      join(dir, ".stack.toml"),
      '[stack]\nversion = "1"\n\n[services.db]\nprovider = "supabase"\nsecrets = ["SUPABASE_URL"]\n',
    );
    const { code, out } = runWithStubs(BOTH, APPLY, dir);

    expect(code).toBe(0);
    expect(out).toContain("1 added, 1 skipped.");
    expect(Object.keys((await readConfig(dir)).services).sort()).toEqual(["db", "posthog"]);
  });

  test("one failed service exits 1 but the rest are still added", async () => {
    const { code, out } = runWithStubs({ supabase: { fail: true }, posthog: {} }, APPLY, dir);

    expect(code).toBe(1);
    expect(out).toContain("1 added, 0 skipped, 1 failed (supabase; reasons above)");
    expect(out).toContain(`\`stack templates apply ${TEMPLATE}\` again`);
    expect(Object.keys((await readConfig(dir)).services)).toEqual(["posthog"]);
  });

  test("--no-continue-on-error stops at the first failure", async () => {
    const { code, out } = runWithStubs(
      { supabase: { fail: true }, posthog: {} },
      [...APPLY, "--no-continue-on-error"],
      dir,
    );

    expect(code).toBe(1);
    expect(out).toContain("0 added, 0 skipped, 1 failed (supabase; reasons above)");
    expect((await readConfig(dir)).services).toEqual({});
    expect(vault()).toEqual({});
  });

  test("an unknown template writes no project", () => {
    const { code, out } = runWithStubs(BOTH, ["templates", "apply", "nextjs-supabse-posthog"], dir);

    expect(code).toBe(1);
    expect(out).toContain(`Did you mean ${TEMPLATE}?`);
    expect(existsSync(join(dir, ".stack.toml"))).toBe(false);
  });
});
