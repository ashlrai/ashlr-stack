import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { marked } from "marked";
import {
  headingAnchors,
  localLinks,
  missingRelativeTargets,
  occurrenceCount,
  occurrenceOffsets,
  relativeLinkTargets,
  releaseSection,
} from "./markdown-test-helpers.ts";

test("occurrence helpers count non-overlapping matches", () => {
  expect(occurrenceCount("aaaa", "aa")).toBe(2);
  expect(occurrenceCount("abc", "x")).toBe(0);
  expect(occurrenceOffsets("aaaa", "aa")).toEqual([0, 2]);
  expect(occurrenceOffsets("x-y-x", "x")).toEqual([0, 4]);
  expect(occurrenceOffsets("abc", "x")).toEqual([]);
});

test("releaseSection stops at the next release heading and keeps subsections", () => {
  const text = "# Changelog\n\n## 0.2.0\n\n### Fixed\n\n- b\n\n## 0.1.0\n\n- a\n";
  expect(releaseSection(text, "## 0.2.0")).toBe("## 0.2.0\n\n### Fixed\n\n- b\n\n");
  expect(releaseSection(text, "## 0.1.0")).toBe("## 0.1.0\n\n- a\n");
});

test("headingAnchors numbers repeats, drops link syntax and reads strings or tokens alike", () => {
  const markdown = [
    "# Stack `apply`",
    "## Fixed",
    "## Fixed",
    "## [0.1.0](https://example.invalid/r) -- first_release",
    "## Cafe\u0301 notes",
    "```md",
    "## Not a heading",
    "```",
  ].join("\n");
  const expected = new Set(["stack-apply", "fixed", "fixed-1", "010----first_release", "cafe\u0301-notes"]);
  expect(headingAnchors(markdown)).toEqual(expected);
  expect(headingAnchors(marked.lexer(markdown))).toEqual(expected);
});

test("localLinks keeps relative and same-page links only", () => {
  const markdown = [
    "[Relative](./a.md#x) [Same page](#top) [Web](https://example.invalid/a.md)",
    "[Mail](mailto:a@example.invalid) [Site](/docs/a) `[Code](./ignored.md)`",
  ].join("\n");
  expect(localLinks(markdown)).toEqual(["./a.md#x", "#top"]);
});

test("relativeLinkTargets follows reference definitions and skips code, web and absolute targets", () => {
  const markdown = [
    "[Inline](./a.md) [Same page](#top) [Web](https://example.invalid/a.md)",
    "[Site](/docs/a) [Query](?tab=1) [Reference][Ref] [Undefined][nope]",
    "`[Code](./ignored.md)`",
    "",
    "[ref]: ../b.ts#L1",
  ].join("\n");
  expect(relativeLinkTargets(markdown)).toEqual(["./a.md", "#top", "../b.ts#L1"]);
});

test("missingRelativeTargets resolves from the doc directory and reports only absent files", () => {
  const root = resolve(import.meta.dir, "..");
  const markdown = [
    "[Helpers](../scripts/markdown-test-helpers.ts?view=source#L1)",
    "[Missing](./markdown-test-helpers-missing-fixture.md)",
    "[Same page](#top) [Site](/docs/a) [Web](https://example.invalid/missing.md)",
  ].join("\n");
  expect(missingRelativeTargets(root, "docs/example.md", markdown)).toEqual([
    "docs/markdown-test-helpers-missing-fixture.md",
  ]);
});
