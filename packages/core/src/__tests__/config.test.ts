import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONFIG_FILENAME,
  LOCAL_FILENAME,
  emptyConfig,
  hasConfig,
  readConfig,
  resolveConfigPath,
  writeConfig,
} from "../config.ts";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function freshCwd(prefix = "stack-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}

describe("config", () => {
  let previousRegistryDir: string | undefined;

  beforeEach(() => {
    previousRegistryDir = process.env.STACK_REGISTRY_DIR;
    process.env.STACK_REGISTRY_DIR = freshCwd();
  });

  afterEach(() => {
    if (previousRegistryDir === undefined)
      Reflect.deleteProperty(process.env, "STACK_REGISTRY_DIR");
    else process.env.STACK_REGISTRY_DIR = previousRegistryDir;
  });

  test("emptyConfig produces a fresh project id and default dev env", () => {
    const config = emptyConfig();
    const other = emptyConfig();
    expect(config.stack.version).toBe("1");
    expect(config.stack.project_id).toMatch(/^stk_[a-f0-9]{12}$/);
    expect(config.environments).toEqual([{ name: "dev", default: true }]);
    expect(config.services).toEqual({});
    expect(other.stack.project_id).toMatch(/^stk_[a-f0-9]{12}$/);
    expect(other.stack.project_id).not.toBe(config.stack.project_id);
    expect(other.environments).toEqual([{ name: "dev", default: true }]);
  });

  test("writeConfig → readConfig round-trips", async () => {
    const cwd = freshCwd();
    const original = emptyConfig("nextjs-supabase-posthog");
    original.services.supabase = {
      provider: "supabase",
      resource_id: "abcd1234",
      region: "us-east-1",
      secrets: ["SUPABASE_URL", "SUPABASE_ANON_KEY"],
      mcp: "supabase",
      created_at: "2026-04-17T05:00:00Z",
      created_by: "test",
    };
    await writeConfig(original, cwd);

    expect(hasConfig(cwd)).toBe(true);
    expect(resolveConfigPath(cwd).endsWith(CONFIG_FILENAME)).toBe(true);

    const roundTripped = await readConfig(cwd);
    expect(roundTripped.stack.project_id).toBe(original.stack.project_id);
    expect(roundTripped.stack.template).toBe("nextjs-supabase-posthog");
    expect(roundTripped.services.supabase).toEqual(original.services.supabase);
  });

  test("configuration round-trips in a temporary directory with spaces", async () => {
    const cwd = freshCwd("stack test with spaces ");
    try {
      const original = emptyConfig("saas");
      original.services.example = {
        provider: "example",
        resource_id: "resource-1",
        secrets: ["EXAMPLE_KEY"],
        created_at: "2026-04-17T05:00:00Z",
      };

      await writeConfig(original, cwd);
      expect(hasConfig(cwd)).toBe(true);
      expect(await readConfig(cwd)).toEqual(original);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
    expect(existsSync(cwd)).toBe(false);
  });

  test("a full configuration survives serialize → parse with every value preserved", async () => {
    const cwd = freshCwd();
    const original = emptyConfig("saas");
    original.services.supabase = {
      provider: "supabase",
      resource_id: "abcd1234",
      region: "us-east-1",
      secrets: ["SUPABASE_URL", "SUPABASE_ANON_KEY"],
      mcp: "supabase",
      meta: { plan: "free", replicas: 2, nested: { ok: true, tags: ["a", "b"] } },
      created_at: "2026-04-17T05:00:00Z",
      created_by: "test",
    };
    original.services.sentry = {
      provider: "sentry",
      secrets: [],
      created_at: "2026-04-18T05:00:00Z",
    };
    original.environments = [
      { name: "dev", default: true },
      { name: "prod", overrides: { SUPABASE_URL: "SUPABASE_URL_PROD" } },
    ];

    await writeConfig(original, cwd);
    const parsed = await readConfig(cwd);
    expect(parsed).toEqual(original);

    // Re-serializing the parsed config is stable: the files do not drift.
    const shapeBefore = readFileSync(join(cwd, CONFIG_FILENAME), "utf-8");
    const localBefore = readFileSync(join(cwd, LOCAL_FILENAME), "utf-8");
    await writeConfig(parsed, cwd);
    expect(readFileSync(join(cwd, CONFIG_FILENAME), "utf-8")).toBe(shapeBefore);
    expect(readFileSync(join(cwd, LOCAL_FILENAME), "utf-8")).toBe(localBefore);
    expect(await readConfig(cwd)).toEqual(original);
  });

  test("hasConfig returns false without creating files when configuration is missing", () => {
    const cwd = freshCwd();
    expect(hasConfig(cwd)).toBe(false);
    expect(readdirSync(cwd)).toEqual([]);
  });

  test("readConfig throws ConfigNotFoundError when file is missing", async () => {
    const cwd = freshCwd();
    await expect(readConfig(cwd)).rejects.toThrow(/No .stack.toml at/);
  });
  test.each([".stack.toml", ".stack.local.toml"])(
    "rejects malformed %s without rewriting files",
    async (file) => {
      const cwd = freshCwd();
      writeFileSync(join(cwd, CONFIG_FILENAME), '[stack]\nversion = "1"');
      writeFileSync(join(cwd, file), "[broken");
      const err = await readConfig(cwd).catch((e: Error) => e);
      // Names the file and line and says what to do, not smol-toml's bare
      // "Invalid TOML document" plus a code frame.
      expect(err).toMatchObject({ code: "CONFIG_INVALID" });
      expect((err as Error).message).toContain(`${join(cwd, file)} is not valid TOML at line 1:`);
      expect((err as Error).message).toContain("Fix the syntax at that line");
      expect((err as Error).message).not.toContain("Invalid TOML document");
      expect(readFileSync(join(cwd, file), "utf-8")).toBe("[broken");
    },
  );

  test.each(["", "node_modules/", "node_modules/\n", " .stack.local.toml \r\n"])(
    "gitignore update preserves existing content %j and is idempotent",
    async (initial) => {
      const cwd = freshCwd();
      writeFileSync(join(cwd, ".gitignore"), initial);
      const config = emptyConfig();
      await writeConfig(config, cwd);
      const first = readFileSync(join(cwd, ".gitignore"), "utf-8");
      expect(first.startsWith(initial)).toBe(true);
      expect(
        first.split(/\r?\n/).filter((line) => line.trim() === ".stack.local.toml"),
      ).toHaveLength(1);
      await writeConfig(config, cwd);
      expect(readFileSync(join(cwd, ".gitignore"), "utf-8")).toBe(first);
    },
  );

  test("empty shape supplies defaults without creating local files", async () => {
    const cwd = freshCwd();
    writeFileSync(join(cwd, CONFIG_FILENAME), "");
    const config = await readConfig(cwd);
    expect(config.stack.version).toBe("1");
    expect(config.stack.project_id).toMatch(/^stk_[a-f0-9]{12}$/);
    expect(config.services).toEqual({});
    expect(readFileSync(join(cwd, CONFIG_FILENAME), "utf-8")).toBe("");
    expect(existsSync(join(cwd, LOCAL_FILENAME))).toBe(false);
    expect(existsSync(join(cwd, ".gitignore"))).toBe(false);
    expect(config.environments).toEqual([{ name: "dev", default: true }]);
  });

  test("empty shape keeps the local project id but does not add local-only services", async () => {
    const cwd = freshCwd();
    const local =
      '[stack]\nproject_id = "stk_fixture"\n[services.orphan]\nresource_id = "fixture-resource"\n';
    writeFileSync(join(cwd, CONFIG_FILENAME), "");
    writeFileSync(join(cwd, LOCAL_FILENAME), local);

    expect(await readConfig(cwd)).toEqual({
      stack: { version: "1", project_id: "stk_fixture" },
      services: {},
      environments: [{ name: "dev", default: true }],
    });
    expect(readFileSync(join(cwd, CONFIG_FILENAME), "utf-8")).toBe("");
    expect(readFileSync(join(cwd, LOCAL_FILENAME), "utf-8")).toBe(local);
    expect(existsSync(join(cwd, ".gitignore"))).toBe(false);
  });
  test.each(['created_at = "2026-01-01T00:00:00Z"', 'resource_id = "resource-1"'])(
    "legacy service marker %s normalizes optional fields",
    async (marker) => {
      const cwd = freshCwd();
      writeFileSync(
        join(cwd, CONFIG_FILENAME),
        `[services.example]\n${marker}\nmcp = "example"\nregion = "local"\ncreated_by = "test"\n[services.example.meta]\ncount = 2\n`,
      );
      const config = await readConfig(cwd);
      expect(config.stack.version).toBe("1");
      expect(config.stack.project_id).toMatch(/^stk_[a-f0-9]{12}$/);
      expect(config.services.example).toMatchObject({
        provider: "example",
        secrets: [],
        mcp: "example",
        region: "local",
        created_by: "test",
        meta: { count: 2 },
      });
      expect(Number.isNaN(Date.parse(config.services.example!.created_at))).toBe(false);
      await writeConfig(config, cwd);
      expect(await readConfig(cwd)).toEqual(config);
    },
  );

  test("split reader ignores non-table sections and wrong-typed TOML fields", async () => {
    const cwd = freshCwd();
    writeFileSync(
      join(cwd, CONFIG_FILENAME),
      ['stack = "not-a-table"', 'services = "not-a-table"', 'environments = "not-an-array"'].join(
        "\n",
      ),
    );
    writeFileSync(
      join(cwd, LOCAL_FILENAME),
      ['stack = "not-a-table"', 'services = "not-a-table"'].join("\n"),
    );

    const config = await readConfig(cwd);
    expect(config.stack.version).toBe("1");
    expect(config.stack.project_id).toMatch(/^stk_[a-f0-9]{12}$/);
    expect(config.stack.template).toBeUndefined();
    expect(config.services).toEqual({});
    expect(config.environments).toEqual([{ name: "dev", default: true }]);
  });

  test("split reader validates service, local instance, and environment boundaries", async () => {
    const cwd = freshCwd();
    writeFileSync(
      join(cwd, CONFIG_FILENAME),
      [
        "environments = [",
        '  "not-a-table",',
        "  { default = true },",
        '  { name = "staging", default = false, overrides = { GOOD = "VAL", BAD = 7, "__proto__" = "SAFE" } },',
        '  { name = "prod", default = "yes", overrides = "not-a-table" },',
        "]",
        "",
        "[stack]",
        "version = 2",
        "template = 123",
        "",
        "[services]",
        'scalar = "ignored"',
        "",
        "[services.neon]",
        "provider = 42",
        'secrets = ["DATABASE_URL", 99, true]',
        "mcp = 7",
        "",
        "[services.fallback]",
        'secrets = "not-an-array"',
      ].join("\n"),
    );
    writeFileSync(
      join(cwd, LOCAL_FILENAME),
      [
        "[stack]",
        "project_id = 999",
        "",
        "[services]",
        'scalar = "ignored"',
        "",
        "[services.neon]",
        "resource_id = 123",
        "region = false",
        "created_at = 2026-04-17T05:00:00Z",
        "created_by = true",
        "meta = 2026-04-17T05:00:00Z",
      ].join("\n"),
    );

    const config = await readConfig(cwd);
    expect(config.stack.version).toBe("1");
    expect(config.stack.project_id).toMatch(/^stk_[a-f0-9]{12}$/);
    expect(config.stack.template).toBeUndefined();
    expect(Object.keys(config.services)).toEqual(["neon", "fallback"]);
    expect(config.services.neon).toEqual({
      provider: "neon",
      secrets: ["DATABASE_URL"],
      created_at: "1970-01-01T00:00:00Z",
    });
    expect(config.services.fallback).toEqual({
      provider: "fallback",
      secrets: [],
      created_at: "1970-01-01T00:00:00Z",
    });
    expect(config.environments).toHaveLength(2);
    expect(config.environments[0]).toEqual({
      name: "staging",
      default: false,
      overrides: Object.fromEntries([
        ["GOOD", "VAL"],
        ["__proto__", "SAFE"],
      ]),
    });
    expect(Object.getPrototypeOf(config.environments[0]!.overrides)).toBe(Object.prototype);
    expect(Object.hasOwn(config.environments[0]!.overrides!, "__proto__")).toBe(true);
    expect(config.environments[1]).toEqual({ name: "prod" });
  });

  test("legacy reader validates wrong-typed fields without leaking invalid types", async () => {
    const cwd = freshCwd();
    writeFileSync(
      join(cwd, CONFIG_FILENAME),
      [
        "[stack]",
        "version = 2",
        "project_id = 123",
        "template = false",
        "",
        "[services]",
        "scalar = 1",
        "",
        "[services.app]",
        "provider = 7",
        'secrets = ["APP_KEY", 2]',
        'resource_id = "res-1"',
        "region = 9",
        "mcp = true",
        "meta = 2026-04-17T05:00:00Z",
        "created_at = 12345",
        "created_by = true",
      ].join("\n"),
    );

    const config = await readConfig(cwd);
    expect(config.stack.version).toBe("1");
    expect(config.stack.project_id).toMatch(/^stk_[a-f0-9]{12}$/);
    expect(config.stack.template).toBeUndefined();
    expect(Object.keys(config.services)).toEqual(["app"]);
    expect(config.services.app).toMatchObject({
      provider: "app",
      secrets: ["APP_KEY"],
      resource_id: "res-1",
    });
    expect(config.services.app!.region).toBeUndefined();
    expect(config.services.app!.mcp).toBeUndefined();
    expect(config.services.app!.meta).toBeUndefined();
    expect(config.services.app!.created_by).toBeUndefined();
    expect(typeof config.services.app!.created_at).toBe("string");
    expect(Number.isNaN(Date.parse(config.services.app!.created_at))).toBe(false);
    expect(config.environments).toEqual([{ name: "dev", default: true }]);
  });
});
