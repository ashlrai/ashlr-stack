import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { extractMarkdownLinks, resolveDocLink, stripMarkdownCode } from "./repo-hygiene.ts";

const root = resolve(import.meta.dir, "..");
const docPath = "docs/fleet-repo-hygiene.md";
const doc = readFileSync(resolve(root, docPath), "utf8");

function missingRelativeTargets(markdown: string): string[] {
  return extractMarkdownLinks(stripMarkdownCode(markdown))
    .map((target) => target.split("?")[0] ?? target)
    .map((target) => resolveDocLink(docPath, target))
    .filter((target): target is string => target !== null)
    .filter((target) => !existsSync(resolve(root, target)));
}

test("fleet repo hygiene resolves every relative file link from the doc directory offline", () => {
  expect(missingRelativeTargets(doc)).toEqual([]);
});

test("fleet repo hygiene link check reports missing relative file targets", () => {
  const fixture = [
    "[Fleet commands](fleet-commands.md)",
    "[Markdown renderer](../scripts/repo-hygiene.ts)",
    "[Guide section](fleet-repo-hygiene.md#read-the-output)",
    "[Package source](../packages/cli/src/lib/doctor-repos.ts)",
    "[Missing](./fleet-repo-hygiene-missing-fixture.md)",
    "[Same page](#what-the-report-checks)",
    "[External](https://example.invalid/fleet-repo-hygiene.md)",
    "`[Code example](./ignored-in-code.md)`",
  ].join("\n");

  expect(missingRelativeTargets(fixture)).toEqual(["docs/fleet-repo-hygiene-missing-fixture.md"]);
});
