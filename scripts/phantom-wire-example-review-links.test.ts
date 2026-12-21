import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { missingRelativeTargets } from "./markdown-test-helpers.ts";

const root = resolve(import.meta.dir, "..");
const docPath = "docs/phantom-wire-example-review.md";
const doc = readFileSync(resolve(root, docPath), "utf8");

test("Phantom wire example review resolves every relative markdown link from the doc directory", () => {
  expect(missingRelativeTargets(root, docPath, doc)).toEqual([]);
});

test("Phantom wire example review link check reports missing relative targets", () => {
  const fixture = [
    "[Guide](phantom-wiring-status.md#webhook-examples)",
    "[Source](../packages/core/src/ai/phantom-wire.ts)",
    "[Missing](./phantom-wire-example-review-missing-fixture.md)",
    "[Same page](#review-a-phantom-wire-webhook-example)",
    "[External](https://example.invalid/missing.md)",
    "`[Code example](./ignored-in-code.md)`",
  ].join("\n");

  expect(missingRelativeTargets(root, docPath, fixture)).toEqual([
    "docs/phantom-wire-example-review-missing-fixture.md",
  ]);
});
