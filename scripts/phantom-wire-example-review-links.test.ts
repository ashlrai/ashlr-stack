import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { extractMarkdownLinks, resolveDocLink, stripMarkdownCode } from "./repo-hygiene.ts";

const root = resolve(import.meta.dir, "..");
const docPath = "docs/phantom-wire-example-review.md";
const doc = readFileSync(resolve(root, docPath), "utf8");

function missingRelativeTargets(markdown: string): string[] {
  return extractMarkdownLinks(stripMarkdownCode(markdown))
    .map((target) => target.split("?")[0] ?? target)
    .map((target) => resolveDocLink(docPath, target))
    .filter((target): target is string => target !== null)
    .filter((target) => !existsSync(resolve(root, target)));
}

test("Phantom wire example review resolves every relative markdown link from the doc directory", () => {
  expect(missingRelativeTargets(doc)).toEqual([]);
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

  expect(missingRelativeTargets(fixture)).toEqual([
    "docs/phantom-wire-example-review-missing-fixture.md",
  ]);
});
