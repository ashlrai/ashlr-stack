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
import { StackError } from "../errors.ts";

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

  // A field with the wrong type used to read as absent: the service lost its
  // secrets in every command, and the next write dropped it from the file.
  const WRONG_SHAPES: Array<[label: string, file: string, toml: string[], message: string]> = [
    [
      "services is a string",
      CONFIG_FILENAME,
      ['services = "not-a-table"'],
      '`services` must be a table of services, but it is a string. Write each service as a `[services.<name>]` section holding `provider = "<provider>"`, or delete the line and run `stack add <provider>`, then retry.',
    ],
    [
      "a service is a scalar",
      CONFIG_FILENAME,
      ["[services]", "neon = 1"],
      '`services.neon` must be a table, but it is a number. Write each service as a `[services.neon]` section holding `provider = "<provider>"`, or delete the line and run `stack add <provider>`, then retry.',
    ],
    [
      "secrets is a string",
      CONFIG_FILENAME,
      ["[services.neon]", 'secrets = "DATABASE_URL"'],
      '`services.neon.secrets` must be a list of secret names, but it is a string. Write it as `secrets = ["NAME_ONE", "NAME_TWO"]`, then retry.',
    ],
    [
      "secrets holds a non-string",
      CONFIG_FILENAME,
      ["[services.neon]", 'secrets = ["DATABASE_URL", 99, true]'],
      '`services.neon.secrets` must be a list of secret names, but it is a list with a non-string item. Write it as `secrets = ["NAME_ONE", "NAME_TWO"]`, then retry.',
    ],
    [
      "provider is a number",
      CONFIG_FILENAME,
      ["[services.neon]", "provider = 42"],
      '`services.neon.provider` must be a string, but it is a number. Put the value in quotes (`provider = "<value>"`), then retry.',
    ],
    [
      "mcp is a table",
      CONFIG_FILENAME,
      ["[services.neon.mcp]", 'name = "neon"'],
      '`services.neon.mcp` must be a string, but it is a table. Write it as `mcp = "<value>"`, then retry.',
    ],
    [
      "stack is a string",
      CONFIG_FILENAME,
      ['stack = "not-a-table"'],
      '`stack` must be a table, but it is a string. Write it as a `[stack]` section holding `version = "1"`, then retry.',
    ],
    [
      "version is a number",
      CONFIG_FILENAME,
      ["[stack]", "version = 2"],
      '`stack.version` must be a string, but it is a number. Put the value in quotes (`version = "<value>"`), then retry.',
    ],
    [
      "environments is a string",
      CONFIG_FILENAME,
      ['environments = "not-an-array"'],
      '`environments` must be a list of environments, but it is a string. Write each one as an `[[environments]]` section holding `name = "<name>"`, then retry.',
    ],
    [
      "an environment is a string",
      CONFIG_FILENAME,
      ['environments = ["prod"]'],
      '`environments[0]` must be a table, but it is a string. Write each one as an `[[environments]]` section holding `name = "<name>"`, then retry.',
    ],
    [
      "an environment has no name",
      CONFIG_FILENAME,
      ["[[environments]]", 'name = "dev"', "[[environments]]", "default = true"],
      '`environments[1]` has no `name`. Add `name = "<name>"` to that `[[environments]]` section, then retry.',
    ],
    [
      "default is a string",
      CONFIG_FILENAME,
      ["[[environments]]", 'name = "prod"', 'default = "yes"'],
      "`environments[0].default` must be true or false, but it is a string. Write it as `default = true` or `default = false`, without quotes, then retry.",
    ],
    [
      "overrides is a string",
      CONFIG_FILENAME,
      ["[[environments]]", 'name = "prod"', 'overrides = "not-a-table"'],
      '`environments[0].overrides` must be a table, but it is a string. Write it as `overrides = { NAME = "<value>" }`, then retry.',
    ],
    [
      "an override is a number",
      CONFIG_FILENAME,
      ["[[environments]]", 'name = "prod"', "overrides = { PORT = 3000 }"],
      '`environments[0].overrides.PORT` must be a string, but it is a number. Put the value in quotes (`PORT = "<value>"`), then retry.',
    ],
    [
      "local resource_id is a number",
      LOCAL_FILENAME,
      ["[services.neon]", "resource_id = 123"],
      '`services.neon.resource_id` must be a string, but it is a number. Put the value in quotes (`resource_id = "<value>"`), then retry.',
    ],
    [
      "local created_at is an unquoted date",
      LOCAL_FILENAME,
      ["[services.neon]", "created_at = 2026-04-17T05:00:00Z"],
      '`services.neon.created_at` must be a string, but it is a date. Write it as `created_at = "<value>"`, then retry.',
    ],
    [
      "local meta is a boolean",
      LOCAL_FILENAME,
      ["[services.neon]", "meta = true"],
      "`services.neon.meta` must be a table, but it is a boolean. Write it as a `[services.neon.meta]` section, then retry.",
    ],
    [
      "local project_id is a number",
      LOCAL_FILENAME,
      ["[stack]", "project_id = 999"],
      '`stack.project_id` must be a string, but it is a number. Put the value in quotes (`project_id = "<value>"`), then retry.',
    ],
    [
      "legacy single file with a wrong-typed field",
      CONFIG_FILENAME,
      ["[stack]", 'project_id = "stk_legacy"', "[services.app]", "region = 9"],
      '`services.app.region` must be a string, but it is a number. Put the value in quotes (`region = "<value>"`), then retry.',
    ],
  ];

  test.each(WRONG_SHAPES)(
    "readConfig names the key and the fix when %s",
    async (_label, file, toml, message) => {
      const cwd = freshCwd();
      const valid = '[services.neon]\nprovider = "neon"\nsecrets = ["DATABASE_URL"]\n';
      writeFileSync(join(cwd, CONFIG_FILENAME), file === CONFIG_FILENAME ? toml.join("\n") : valid);
      if (file === LOCAL_FILENAME) writeFileSync(join(cwd, LOCAL_FILENAME), toml.join("\n"));

      const err = await readConfig(cwd).catch((e) => e);
      expect(err).toBeInstanceOf(StackError);
      expect(err.code).toBe("CONFIG_INVALID");
      // Full path, key, expected shape and the exact spelling to write.
      expect(err.message).toBe(`${join(cwd, file)}: ${message}`);
    },
  );

  // docs/stack-toml-schema.md: unknown keys are ignored and dropped on the next
  // write; there is no exactly-one-default check; a missing provider becomes
  // the service key and missing secrets become [].
  test("unknown keys are ignored on read and dropped on write", async () => {
    const cwd = freshCwd();
    writeFileSync(
      join(cwd, CONFIG_FILENAME),
      [
        "[stack]",
        'version = "1"',
        "future_flag = true",
        "[services.neon]",
        "extra = 1",
        "[[environments]]",
        'name = "dev"',
        "default = true",
        "[[environments]]",
        'name = "prod"',
        "default = true",
      ].join("\n"),
    );
    const config = await readConfig(cwd);
    expect(config.services.neon).toMatchObject({ provider: "neon", secrets: [] });
    expect(config.environments.filter((e) => e.default)).toHaveLength(2);

    await writeConfig(config, cwd);
    const written = readFileSync(join(cwd, CONFIG_FILENAME), "utf-8");
    expect(written).not.toContain("future_flag");
    expect(written).not.toContain("extra");
  });

  test("a wrong-typed field is reported without echoing its value", async () => {
    const cwd = freshCwd();
    writeFileSync(
      join(cwd, CONFIG_FILENAME),
      '[services.stripe]\nsecrets = "sk_live_pasted_by_mistake"\n',
    );
    const err = await readConfig(cwd).catch((e) => e);
    expect(err.message).toContain("`services.stripe.secrets` must be a list of secret names");
    expect(err.message).not.toContain("sk_live_pasted_by_mistake");
  });

  test("a wrong-typed config is left on disk untouched", async () => {
    const cwd = freshCwd();
    const text = '[services.neon]\nsecrets = "DATABASE_URL"\n';
    writeFileSync(join(cwd, CONFIG_FILENAME), text);
    await expect(readConfig(cwd)).rejects.toThrow("services.neon.secrets");
    expect(readFileSync(join(cwd, CONFIG_FILENAME), "utf-8")).toBe(text);
    expect(readdirSync(cwd)).toEqual([CONFIG_FILENAME]);
  });

  test("split reader keeps unknown keys out and defaults what is absent", async () => {
    const cwd = freshCwd();
    writeFileSync(
      join(cwd, CONFIG_FILENAME),
      [
        "future_top_level = 7",
        "",
        "[[environments]]",
        'name = "staging"',
        "default = false",
        'overrides = { GOOD = "VAL", "__proto__" = "SAFE" }',
        "",
        "[[environments]]",
        'name = "prod"',
        "",
        "[stack]",
        "future_field = 2",
        "",
        "[services.neon]",
        'secrets = ["DATABASE_URL"]',
        "future_field = 7",
        "",
        "[services.fallback]",
      ].join("\n"),
    );
    writeFileSync(
      join(cwd, LOCAL_FILENAME),
      ["[stack]", "future_field = 999", "", "[services.neon]", "future_field = true"].join("\n"),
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

  test("legacy reader keeps instance fields and ignores unknown keys", async () => {
    const cwd = freshCwd();
    writeFileSync(
      join(cwd, CONFIG_FILENAME),
      [
        "[stack]",
        'project_id = "stk_0123456789ab"',
        "future_field = false",
        "",
        "[services.app]",
        'secrets = ["APP_KEY"]',
        'resource_id = "res-1"',
        "future_field = 9",
      ].join("\n"),
    );

    const config = await readConfig(cwd);
    expect(config.stack).toEqual({ version: "1", project_id: "stk_0123456789ab" });
    expect(Object.keys(config.services)).toEqual(["app"]);
    expect(config.services.app).toMatchObject({
      provider: "app",
      secrets: ["APP_KEY"],
      resource_id: "res-1",
    });
    expect(Number.isNaN(Date.parse(config.services.app!.created_at))).toBe(false);
    expect(config.environments).toEqual([{ name: "dev", default: true }]);
  });
});
