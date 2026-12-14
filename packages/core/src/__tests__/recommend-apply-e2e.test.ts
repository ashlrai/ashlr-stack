/**
 * End-to-end integration test for the `stack recommend → stack apply` flow.
 *
 * Exercises the real pipeline via core exports (not by spawning the CLI):
 *
 *   retrieve(query)
 *     → recipeFromRetrieval(...)
 *     → writeRecipe(..., cwd)                  // creates .stack/recipes/<id>.toml
 *     → readRecipe(id, cwd)                    // round-trips through TOML
 *     → wirePhantomForRecipe(recipe, { cwd })  // reads the fake Phantom vault
 *
 * Calling the real provider CLIs (`stack add <provider>`) is out of scope:
 * those make live HTTPS/OAuth calls. This test stops at the phantom-wire
 * boundary, which is exactly what `stack apply --noWire` would skip.
 *
 * The `setupFakePhantom` harness stubs out the Phantom CLI via a PATH-prefix
 * shell script, so `wirePhantomForRecipe` can shell out for real without
 * hitting the user's actual vault. We assert on its call log.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retrieve } from "../ai/catalog-index.ts";
import { wirePhantomForRecipe } from "../ai/phantom-wire.ts";
import {
  type Recipe,
  listRecipes,
  readRecipe,
  recipeFromRetrieval,
  writeRecipe,
} from "../ai/recipe.ts";
import { type Harness, setupFakePhantom } from "./_harness.ts";

// `wirePhantomForRecipe` spawns the fake `phantom` shim (bash + a Bun JSON
// helper), which takes multiple seconds on loaded machines.
setDefaultTimeout(30_000);

describe("recommend → apply e2e", () => {
  let harness: Harness;
  // A project-scratch cwd, separate from the phantom harness's own dir, so
  // `.stack/recipes/*.toml` lands in an isolated location we can assert on.
  let projectDir: string;

  beforeEach(() => {
    harness = setupFakePhantom();
    projectDir = mkdtempSync(join(tmpdir(), "stack-e2e-project-"));
  });

  afterEach(() => {
    harness.cleanup();
    try {
      rmSync(projectDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  });

  it("happy path: retrieve → recipeFromRetrieval → writeRecipe → readRecipe → wirePhantomForRecipe", async () => {
    // 1) Simulate `stack recommend "postgres database"` — catalog retrieval.
    const hits = retrieve("postgres database", { k: 3 });
    expect(hits.length).toBeGreaterThan(0);

    // Build a recipe deterministically from small, pure-API-key providers so
    // the apply path never touches a real OAuth flow.
    const recipe: Recipe = {
      id: "postgres-database-e2e",
      query: "postgres database",
      createdAt: new Date().toISOString(),
      providers: [
        { name: "neon", rationale: "database, postgres" },
        { name: "openai", rationale: "ai" },
        { name: "anthropic", rationale: "ai" },
      ],
      guidance: "Neon for DB, OpenAI + Anthropic for AI.",
    };

    // 2) Simulate `--save` — freeze the recipe to TOML under the project cwd.
    const path = await writeRecipe(recipe, projectDir);
    expect(path.replaceAll("\\", "/")).toContain(".stack/recipes/postgres-database-e2e.toml");
    expect(existsSync(path)).toBe(true);

    // 3) Simulate `stack apply <id>` reading the TOML back.
    const loaded = await readRecipe("postgres-database-e2e", projectDir);
    expect(loaded.id).toBe(recipe.id);
    expect(loaded.providers.map((p) => p.name)).toEqual(["neon", "openai", "anthropic"]);

    // 4) Check the vault via the fake Phantom CLI. `stack add` (skipped here,
    // it needs OAuth) already stored NEON_API_KEY; the AI keys are missing.
    writeFileSync(harness.vaultPath, JSON.stringify({ NEON_API_KEY: "neon_real" }));
    const result = await wirePhantomForRecipe(loaded, { cwd: projectDir });

    expect(result.present).toEqual(["neon:NEON_API_KEY"]);
    expect(result.missing).toEqual(
      expect.arrayContaining(["openai:OPENAI_API_KEY", "anthropic:ANTHROPIC_API_KEY"]),
    );
    expect(result.skipped).toEqual([]);

    // No webhook stubs for these providers — none are in the webhook-capable set.
    expect(result.webhooks).toEqual([]);

    // 5) Apply only reads names from Phantom; it never writes placeholders
    // (Phantom refuses secret values in argv) and leaves the vault untouched.
    expect(harness.callsTo("add")).toEqual([]);
    const vault = JSON.parse(readFileSync(harness.vaultPath, "utf-8")) as Record<string, string>;
    expect(vault).toEqual({ NEON_API_KEY: "neon_real" });

    // Simulate a user adding one missing value, then check again.
    const updatedVault = { ...vault, OPENAI_API_KEY: "openai_real" };
    writeFileSync(harness.vaultPath, JSON.stringify(updatedVault));
    const rechecked = await wirePhantomForRecipe(loaded, { cwd: projectDir });
    expect(rechecked.present).toEqual(["neon:NEON_API_KEY", "openai:OPENAI_API_KEY"]);
    expect(rechecked.missing).toEqual(
      result.missing.filter((name) => name !== "openai:OPENAI_API_KEY"),
    );
    expect(harness.callsTo("add")).toEqual([]);
    expect(JSON.parse(readFileSync(harness.vaultPath, "utf-8"))).toEqual(updatedVault);
  });

  it("noWire: true performs zero phantom vault calls and writes no webhook stubs", async () => {
    // Use stripe so we can also prove the webhook stub is skipped — stripe is
    // in WEBHOOK_PROVIDERS, so it would otherwise drop a stub file.
    const recipe: Recipe = {
      id: "payments-nowire",
      query: "payments",
      createdAt: "2026-04-18T00:00:00.000Z",
      providers: [{ name: "stripe", rationale: "payments" }],
    };
    await writeRecipe(recipe, projectDir);
    const loaded = await readRecipe("payments-nowire", projectDir);

    const result = await wirePhantomForRecipe(loaded, {
      cwd: projectDir,
      noWire: true,
    });
    expect(result).toEqual({ present: [], missing: [], webhooks: [], skipped: [] });

    // Zero phantom calls for recipe secrets.
    expect(harness.callsTo("add")).toEqual([]);

    // And no webhook stub file dropped.
    expect(existsSync(join(projectDir, ".stack/webhooks/stripe.ts"))).toBe(false);
  });

  it("writeRecipe rejects a recipe referencing an unknown provider", async () => {
    const recipe: Recipe = {
      id: "bad",
      query: "unknown",
      createdAt: "2026-04-18T00:00:00.000Z",
      providers: [{ name: "not-a-real-provider" }],
    };
    await expect(writeRecipe(recipe, projectDir)).rejects.toThrow(/unknown provider/i);

    // The thrown error should be a `StackError` with the typed code.
    let caughtCode: string | undefined;
    try {
      await writeRecipe(recipe, projectDir);
    } catch (err) {
      caughtCode = (err as { code?: string }).code;
    }
    expect(caughtCode).toBe("UNKNOWN_PROVIDER_IN_RECIPE");
  });

  it("recipe round-trip preserves rationale fields on providers", async () => {
    const recipe: Recipe = {
      id: "rationale-roundtrip",
      query: "mixed",
      createdAt: "2026-04-18T00:00:00.000Z",
      providers: [
        { name: "openai", rationale: "primary llm" },
        { name: "anthropic", rationale: "fallback + tool use" },
        { name: "stripe", rationale: "billing" },
      ],
      guidance: "ai + payments",
    };
    await writeRecipe(recipe, projectDir);
    const loaded = await readRecipe("rationale-roundtrip", projectDir);

    expect(loaded.providers).toEqual([
      { name: "openai", rationale: "primary llm" },
      { name: "anthropic", rationale: "fallback + tool use" },
      { name: "stripe", rationale: "billing" },
    ]);
    expect(loaded.guidance).toBe("ai + payments");
  });

  it("listRecipes returns freshly-written recipe by id", async () => {
    const base: Omit<Recipe, "id" | "query"> = {
      createdAt: "2026-04-18T12:00:00.000Z",
      providers: [{ name: "openai" }],
    };
    await writeRecipe({ ...base, id: "list-me-a", query: "a" }, projectDir);
    await writeRecipe({ ...base, id: "list-me-b", query: "b" }, projectDir);

    // recipeFromRetrieval → writeRecipe is the shape `stack recommend --save`
    // uses; prove it lands in the same listing surface `stack apply` reads.
    const fromRetrieval = recipeFromRetrieval(
      "openai inference",
      [
        {
          provider: { name: "openai" } as never,
          score: 9,
          matched: ["ai"],
        },
      ],
      "ai only",
    );
    await writeRecipe(fromRetrieval, projectDir);

    const listed = await listRecipes(projectDir);
    const ids = listed.map((r) => r.id);
    expect(ids).toContain("list-me-a");
    expect(ids).toContain("list-me-b");
    expect(ids).toContain(fromRetrieval.id);

    // Spot-check the `recipeFromRetrieval`-derived entry survived the
    // round-trip with its rationale intact.
    const fromList = listed.find((r) => r.id === fromRetrieval.id);
    if (!fromList) throw new Error(`listRecipes missing ${fromRetrieval.id}`);
    expect(fromList.providers).toEqual([{ name: "openai", rationale: "ai" }]);
    expect(fromList.guidance).toBe("ai only");
  });
});
