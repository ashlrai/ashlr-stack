import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { missingRelativeTargets } from "./markdown-test-helpers.ts";

const root = resolve(import.meta.dir, "..");
const docPath = "docs/phantom-wire-example-trust.md";
const doc = readFileSync(resolve(root, docPath), "utf8");

test("Phantom wire example trust doc resolves every relative markdown link from the doc directory", () => {
  expect(missingRelativeTargets(root, docPath, doc)).toEqual([]);
});

test("Phantom wire example trust link check reports missing relative targets", () => {
  const fixture = [
    "[Guide](phantom-wiring-status.md#webhook-examples)",
    "[API](../packages/core/src/phantom.ts)",
    "[CLI](../packages/cli/src/index.ts?view=source)",
    "[Missing](./phantom-wire-example-trust-missing-fixture.md)",
    "[Same page](#trusting-a-phantom-wire-example)",
    "[External](https://example.invalid/missing.md)",
    "`[Code example](./ignored-in-code.md)`",
  ].join("\n");

  expect(missingRelativeTargets(root, docPath, fixture)).toEqual([
    "docs/phantom-wire-example-trust-missing-fixture.md",
  ]);
});
