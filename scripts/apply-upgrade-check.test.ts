import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { extractMarkdownLinks, resolveDocLink, stripMarkdownCode } from "./repo-hygiene";

const root = resolve(import.meta.dir, "..");
const docPath = "docs/apply-upgrade-check.md";
const doc = readFileSync(resolve(root, docPath), "utf8");
const changelog = readFileSync(resolve(root, "CHANGELOG.md"), "utf8");

test("upgrade checklist directs readers to search for both apply and its placeholder", () => {
  expect(doc.replace(/\s+/g, " ")).toMatch(
    /Search deployment scripts and runbooks for `stack apply`, `TODO_STACK_APPLY`/,
  );
});

test("upgrade checklist tracks the changelog's historical and current behavior", () => {
  const fix = changelog.split("## 0.2.1 (2026-10-16)")[1]?.split("\n## ")[0] ?? "";
  const current = changelog.split("## Unreleased")[1]?.split("\n## ")[0] ?? "";
  expect(fix).toContain("every call failed");
  expect(fix).toContain("`WireResult.envelopes` is replaced by `present` and `missing`");
  expect(current).toContain("including providers that failed");
  expect(current).toContain("a missing name does not itself fail apply");
  for (const text of [
    "every call failed",
    "`WireResult.envelopes`",
    "`present` and `missing`",
    "`skipped`",
    "Missing\n  names alone do not fail apply; provider failures do",
    "including failed providers",
    "`--noWire` skips both the inventory check and\n  webhook stubs",
  ]) {
    expect(doc).toContain(text);
  }
});

test("checklist directs operators to identify dependencies and safely resolve uncertainty", () => {
  for (const text of [
    "scripts and runbooks",
    "`TODO_STACK_APPLY`",
    "saved wiring output",
    "`not in Phantom`",
    "`phantom add <NAME>`",
    "Do not pass the value as an argument",
    "skipped or failed wiring check is\n  unknown",
    "leave the check unresolved",
  ]) {
    expect(doc).toContain(text);
  }
  expect(doc).not.toMatch(/phantom add[^\n`]*TODO_STACK_APPLY/);
});

const missingLinkFixture = [
  "[changelog](../CHANGELOG.md#unreleased)",
  "[troubleshooting](./apply-troubleshooting.md?view=source#apply)",
  "[missing](./apply-upgrade-check-missing-fixture.md)",
  "[section](#upgrade-check)",
  "[external](https://example.invalid/guide.md)",
  "`[example](./example-only.md)`",
].join("\n");

test.each([
  { name: "upgrade checklist", markdown: doc, missing: [] },
  {
    name: "fixture with a missing relative link",
    markdown: missingLinkFixture,
    missing: ["docs/apply-upgrade-check-missing-fixture.md"],
  },
])("$name reports the expected missing file targets", ({ markdown, missing }) => {
  const targets = extractMarkdownLinks(stripMarkdownCode(markdown))
    .map((target) => resolveDocLink(docPath, target.split("?")[0]))
    .filter((target) => target !== null);

  expect(targets.length).toBeGreaterThan(0);
  expect(targets.filter((target) => !existsSync(resolve(root, target)))).toEqual([...missing]);
});

test("first checklist item names apply and the old placeholder and sends readers to affected scripts", () => {
  const first = doc.split("- [ ] ")[1]?.replace(/\s+/g, " ") ?? "";
  expect(first).toContain("`stack apply`");
  expect(first).toContain("`TODO_STACK_APPLY`");
  expect(first).toMatch(/Search deployment scripts and runbooks/);
});
