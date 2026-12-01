import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("the apply glossary records the original attempt before the retry", () => {
  const guide = readFileSync(join(import.meta.dir, "../docs/apply-changelog-reader-guide.md"), "utf8");
  const row = guide.split("\n").find((line) => line.startsWith("| `TODO_STACK_APPLY` |"));

  expect(row).toBeDefined();
  expect(row).toMatch(/old wiring passed to `phantom add`, first with `--rotate` and then without/);
});
