import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const guidePath = resolve(import.meta.dir, "../docs/apply-changelog-maintenance.md");
const guide = readFileSync(guidePath, "utf8");

test("maintenance guide links to existing relative Markdown files", () => {
  const links = [...guide.matchAll(/\]\(([^)]+\.md)(?:#[^)]*)?\)/g)].map((match) => match[1]);
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    expect(existsSync(resolve(dirname(guidePath), link)), link).toBe(true);
  }
});

test("the maintenance link reaches the existing instructions", () => {
  const readerGuide = readFileSync(resolve(dirname(guidePath), "apply-changelog-reader-guide.md"), "utf8");
  expect(guide).toContain("apply-changelog-reader-guide.md#maintaining-these-notes");
  expect(readerGuide).toContain("## Maintaining these notes");
});

test("maintenance guide includes the apply search terms", () => {
  const searchTerms = guide.match(/^Search terms: (.+)$/m)?.[1];
  expect(searchTerms).toContain("`stack apply`");
  expect(searchTerms).toContain("`TODO_STACK_APPLY`");
});
