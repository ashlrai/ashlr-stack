import { afterEach, beforeEach, expect, it, setDefaultTimeout } from "bun:test";
import { writeFileSync } from "node:fs";
import { wirePhantomForRecipe } from "../ai/phantom-wire.ts";
import type { Recipe } from "../ai/recipe.ts";
import { type Harness, setupFakePhantom } from "./_harness.ts";

setDefaultTimeout(30_000);

const recipe: Recipe = {
  id: "example",
  query: "example",
  createdAt: "2026-04-18T00:00:00.000Z",
  providers: [{ name: "openai" }],
};

let harness: Harness;
beforeEach(() => {
  harness = setupFakePhantom({ OPENAI_API_KEY: "test-value" });
});
afterEach(() => harness.cleanup());

it("classifies a readable inventory without writing placeholders", async () => {
  expect(await wirePhantomForRecipe(recipe, { cwd: harness.dir })).toEqual({
    present: ["openai:OPENAI_API_KEY"],
    missing: [],
    webhooks: [],
    skipped: [],
  });
  writeFileSync(harness.vaultPath, "{}");
  expect(await wirePhantomForRecipe(recipe, { cwd: harness.dir })).toEqual({
    present: [],
    missing: ["openai:OPENAI_API_KEY"],
    webhooks: [],
    skipped: [],
  });
  expect(harness.callsTo("add")).toEqual([]);
});

it("skips an unreadable inventory but still generates the Stripe stub", async () => {
  writeFileSync(harness.vaultPath, "not json");
  const result = await wirePhantomForRecipe(
    { ...recipe, providers: [{ name: "stripe" }] },
    { cwd: harness.dir },
  );
  expect({
    ...result,
    webhooks: result.webhooks.map((path) =>
      path.replaceAll("\\", "/").replace(harness.dir.replaceAll("\\", "/"), "<project>"),
    ),
  }).toEqual({
    present: [],
    missing: [],
    webhooks: ["<project>/.stack/webhooks/stripe.ts"],
    skipped: ["stripe"],
  });
  expect(harness.callsTo("add")).toEqual([]);
});
