import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { extractMarkdownLinks, resolveDocLink, stripMarkdownCode } from "./repo-hygiene.ts";

const root = resolve(import.meta.dir, "..");
const docPath = "docs/phantom-wire-example-outputs.md";
const doc = readFileSync(resolve(root, docPath), "utf8");

function missingRelativeMarkdownTargets(markdown: string): string[] {
  return extractMarkdownLinks(stripMarkdownCode(markdown))
    .map((target) => target.split("?")[0] ?? target)
    .map((target) => resolveDocLink(docPath, target))
    .filter((target): target is string => target !== null)
    .filter((target) => target.endsWith(".md"))
    .filter((target) => !existsSync(resolve(root, target)));
}

test("Phantom wire example outputs resolves every relative Markdown file target from the doc directory", () => {
  expect(missingRelativeMarkdownTargets(doc)).toEqual([]);
});

test("Phantom wire example outputs link check reports a missing relative Markdown target", () => {
  const fixture = [
    "[Inventory](phantom-wiring-status.md#vault-inventory)",
    "[Examples](./phantom-wire-example-source-map.md?view=doc)",
    "[Missing](./phantom-wire-example-outputs-missing-fixture.md)",
    "[Same page](#phantom-wire-example-outputs)",
    "[Source](../packages/core/src/ai/phantom-wire.ts)",
    "[External](https://example.invalid/missing.md)",
    "`[Code example](./ignored-in-code.md)`",
  ].join("\n");

  expect(missingRelativeMarkdownTargets(fixture)).toEqual([
    "docs/phantom-wire-example-outputs-missing-fixture.md",
  ]);
});
