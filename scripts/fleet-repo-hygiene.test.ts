import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { missingRelativeTargets } from "./markdown-test-helpers.ts";

const root = resolve(import.meta.dir, "..");
const docPath = "docs/fleet-repo-hygiene.md";
const doc = readFileSync(resolve(root, docPath), "utf8");

test("fleet repo hygiene resolves every relative file link from the doc directory offline", () => {
  expect(missingRelativeTargets(root, docPath, doc)).toEqual([]);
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

  expect(missingRelativeTargets(root, docPath, fixture)).toEqual(["docs/fleet-repo-hygiene-missing-fixture.md"]);
});
