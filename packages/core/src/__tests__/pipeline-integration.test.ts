import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wirePhantomForRecipe } from "../ai/phantom-wire.ts";
import { type Recipe, readRecipe, writeRecipe } from "../ai/recipe.ts";
import { emptyConfig, writeConfig } from "../config.ts";
import { addService } from "../pipeline.ts";
import type { Provider } from "../providers/_base.ts";
import { providers } from "../providers/index.ts";
import { type Harness, readVault, setupFakePhantom } from "./_harness.ts";

/**
 * End-to-end pipeline test: register a stub provider, run addService, and
 * verify the .stack.toml + fake vault + .mcp.json all get the right writes.
 */
describe("addService full loop", () => {
  let h: Harness;
  let cwd: string;
  let originalCwd: string;

  beforeEach(async () => {
    h = setupFakePhantom();
    cwd = mkdtempSync(join(tmpdir(), "stack-pipeline-"));
    originalCwd = process.cwd();
    process.chdir(cwd);
    await writeConfig(emptyConfig("test-template"), cwd);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    h.cleanup();
  });

  test("stub provider runs login → provision → materialize → writes everything", async () => {
    const stubProvider: Provider = {
      name: "stubsvc",
      displayName: "Stub Service",
      category: "database",
      authKind: "api_key",
      async login() {
        return { token: "stub-token", identity: { id: "user-1" } };
      },
      async provision() {
        return { id: "stub-resource-1", displayName: "stub-resource-1", region: "us-east-1" };
      },
      async materialize(_ctx, resource) {
        return {
          secrets: {
            STUB_URL: `https://${resource.id}.example.com`,
            STUB_API_KEY: "secret-value",
          },
          mcp: {
            name: "stubsvc",
            type: "stdio",
            command: "npx",
            args: ["-y", "fake-mcp"],
          },
        };
      },
    };

    // Hot-register the stub in the provider loader.
    providers.stubsvc = async () => stubProvider;

    const result = await addService({
      providerName: "stubsvc",
      cwd,
      interactive: false,
    });

    expect(result.providerName).toBe("stubsvc");
    expect(result.resourceId).toBe("stub-resource-1");
    expect(result.secretCount).toBe(2);
    expect(result.mcpWired).toBe(true);

    // Secrets landed in the fake vault.
    const vault = await readVault(h.dir);
    expect(vault.STUB_URL).toBe("https://stub-resource-1.example.com");
    expect(vault.STUB_API_KEY).toBe("secret-value");

    // .stack.toml got an entry.
    const { readConfig } = await import("../config.ts");
    const config = await readConfig(cwd);
    expect(config.services.stubsvc).toBeDefined();
    expect(config.services.stubsvc.resource_id).toBe("stub-resource-1");
    expect(config.services.stubsvc.secrets.sort()).toEqual(["STUB_API_KEY", "STUB_URL"]);
    expect(config.services.stubsvc.mcp).toBe("stubsvc");

    // .mcp.json got merged.
    const mcpRaw = await Bun.file(join(cwd, ".mcp.json")).text();
    const mcp = JSON.parse(mcpRaw) as { mcpServers: Record<string, unknown> };
    expect(mcp.mcpServers.stubsvc).toBeDefined();

    Reflect.deleteProperty(providers, "stubsvc");
  });

  test("a provider used by a differently named service is attached to that service, not added twice", async () => {
    // `[services.db]` with `provider = "stubdb"`: the shape a fresh clone has
    // when the committed service name is not the provider name.
    const config = emptyConfig();
    config.services.db = {
      provider: "stubdb",
      secrets: ["STUBDB_URL"],
      created_at: "2026-01-01T00:00:00Z",
    };
    await writeConfig(config, cwd);
    providers.stubdb = async () => ({
      name: "stubdb",
      displayName: "Stub DB",
      category: "database",
      authKind: "api_key",
      async login() {
        return { token: "stub-token" };
      },
      async provision(_ctx, _auth, opts) {
        const id = opts.existingResourceId ?? "stubdb-new";
        return { id, displayName: id };
      },
      async materialize() {
        return { secrets: { STUBDB_URL: "https://stubdb.example.com" } };
      },
    });
    const { readConfig } = await import("../config.ts");

    try {
      // Without --use the provider is already in the stack, under `db`.
      const refused = await addService({ providerName: "stubdb", cwd, interactive: false }).catch(
        (err: Error) => err,
      );
      expect(refused).toMatchObject({ code: "SERVICE_ALREADY_ADDED" });
      expect((refused as Error).message).toContain("`stack info db`");
      expect((refused as Error).message).toContain("`stack remove db`");
      expect(await readVault(h.dir)).toEqual({});

      // `stack add stubdb --use <id>`, the fix `stack doctor` and `stack info`
      // name for a service with no resource id on this machine.
      await addService({
        providerName: "stubdb",
        existingResourceId: "stubdb-existing",
        cwd,
        interactive: false,
      });
      const after = await readConfig(cwd);
      expect(Object.keys(after.services)).toEqual(["db"]);
      expect(after.services.db).toMatchObject({
        provider: "stubdb",
        resource_id: "stubdb-existing",
        secrets: ["STUBDB_URL"],
      });
    } finally {
      Reflect.deleteProperty(providers, "stubdb");
    }
  });

  test("stack apply reports every missing value without writing placeholders", async () => {
    const vault = { NEON_API_KEY: "existing-value", UNRELATED_KEY: "keep-me" };
    writeFileSync(h.vaultPath, JSON.stringify(vault));
    const recipe: Recipe = {
      id: "missing-values",
      query: "database and ai",
      createdAt: "2026-04-18T00:00:00.000Z",
      providers: [{ name: "neon" }, { name: "openai" }, { name: "anthropic" }],
    };
    await writeRecipe(recipe, cwd);

    // Apply reads the saved recipe and uses this wiring result for its report.
    const result = await wirePhantomForRecipe(await readRecipe(recipe.id, cwd), { cwd });
    expect(result).toEqual({
      present: ["neon:NEON_API_KEY"],
      missing: ["neon:DATABASE_URL", "openai:OPENAI_API_KEY", "anthropic:ANTHROPIC_API_KEY"],
      webhooks: [],
      skipped: [],
    });
    expect(h.callsTo("list").length).toBeGreaterThan(0);
    expect(h.callsTo("add")).toEqual([]);
    expect(await readVault(h.dir)).toEqual(vault);
  });
});

test("apply wiring preserves an existing value and leaves missing values absent", async () => {
  const initialVault = {
    NEON_API_KEY: "existing-test-value",
    UNRELATED_KEY: "unrelated-test-value",
  };
  const h = setupFakePhantom(initialVault);
  try {
    const recipe = {
      id: "preserve-existing-value",
      query: "database",
      createdAt: "2026-04-18T00:00:00.000Z",
      providers: [{ name: "neon" }],
    };
    await writeRecipe(recipe, h.dir);
    const loaded = await readRecipe(recipe.id, h.dir);

    // This is the vault-wiring phase used by stack apply after provisioning.
    const result = await wirePhantomForRecipe(loaded, { cwd: h.dir });
    expect(result.present).toEqual(["neon:NEON_API_KEY"]);
    expect(result.missing).toEqual(["neon:DATABASE_URL"]);
    expect(result.skipped).toEqual([]);
    expect(h.callsTo("list")).toEqual([{ cmd: "list", args: ["--json"] }]);
    expect(h.callsTo("add")).toEqual([]);
    expect(h.callsTo("remove")).toEqual([]);
    expect(await readVault(h.dir)).toEqual(initialVault);
  } finally {
    h.cleanup();
  }
});
