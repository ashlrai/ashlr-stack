import { expect, test } from "bun:test";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { marked } from "marked";

const ROOT = realpathSync(new URL("../", import.meta.url));
const DOC = new URL("../docs/apply-placeholder-terminology.md", import.meta.url);

function relativeMarkdownLinks(markdown: string): string[] {
  const tokens = marked.lexer(markdown);
  // Include reference definitions even when they are not currently used.
  const destinations = new Set(Object.values(tokens.links).map((link) => link.href));
  marked.walkTokens(tokens, (token) => {
    if (token.type === "link" || token.type === "image") destinations.add(token.href);
  });
  return [...destinations].filter((target) => !/^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(target));
}

function headingAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type !== "heading") return;
    const base = token.text
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, "")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M} _-]/gu, "")
      .replace(/ /g, "-");
    let anchor = base;
    for (let suffix = 1; anchors.has(anchor); suffix++) anchor = `${base}-${suffix}`;
    anchors.add(anchor);
  });
  return anchors;
}

function brokenLocalLinks(markdown: string): string[] {
  const broken: string[] = [];
  const anchorsByFile = new Map([[realpathSync(DOC), headingAnchors(markdown)]]);
  for (const target of relativeMarkdownLinks(markdown)) {
    const url = new URL(target, DOC);
    if (!statSync(url, { throwIfNoEntry: false })?.isFile()) {
      broken.push(`missing file: ${target}`);
      continue;
    }
    const file = realpathSync(url);
    const location = relative(ROOT, file);
    if (isAbsolute(location) || location === ".." || location.startsWith(`..${sep}`)) {
      broken.push(`outside repository: ${target}`);
      continue;
    }
    if (!url.hash) continue;
    if (!anchorsByFile.has(file)) {
      anchorsByFile.set(file, headingAnchors(readFileSync(file, "utf8")));
    }
    if (!anchorsByFile.get(file)?.has(decodeURIComponent(url.hash.slice(1)))) {
      broken.push(`missing heading: ${target}`);
    }
  }
  return broken;
}

// docs/apply-placeholder-terminology.md absorbed the former
// docs/apply-changelog-terminology.md coverage; keep the offline repo-relative
// Markdown link check on the surviving guide.
test("the apply changelog terminology guide's relative Markdown links and fragments resolve inside the repository", () => {
  const markdown = readFileSync(DOC, "utf8");
  const links = relativeMarkdownLinks(markdown);
  expect(links.length).toBeGreaterThan(0);
  expect(links).toContain("phantom-wiring-status.md#webhook-examples");
  expect(brokenLocalLinks(markdown)).toEqual([]);
});

test("the offline check handles reference links, queries, encoded and same-page heading fragments", () => {
  const markdown = [
    "## Example",
    "## Example",
    "[Same page](#example-1)",
    "[Stub review][stub]",
    "[Changelog](../CHANGELOG.md#021-2026-10-16)",
    "[Manifest](../package.json)",
    "[External](https://example.invalid/missing.md#missing)",
    "`[Inline code](missing.md)`",
    "```md",
    "[Fenced code](missing.md)",
    "```",
    "",
    "[stub]: phantom-wiring-status.md?view=source#webhook-%65xamples",
  ].join("\n");
  expect(relativeMarkdownLinks(markdown).sort()).toEqual([
    "#example-1",
    "../CHANGELOG.md#021-2026-10-16",
    "../package.json",
    "phantom-wiring-status.md?view=source#webhook-%65xamples",
  ]);
  expect(brokenLocalLinks(markdown)).toEqual([]);
});

test("the offline check reports missing files and headings in their actual target document", () => {
  const markdown = [
    "## Webhook examples",
    "[Missing file](missing-terminology-fixture.md)",
    "[Wrong document](../CHANGELOG.md#webhook-examples)",
    "[Wrong local heading](#unreleased)",
    "[Missing stub heading][stub]",
    "",
    "[stub]: phantom-wiring-status.md#missing-heading-fixture",
    "[unused]: missing-reference-fixture.md",
  ].join("\n");
  expect(brokenLocalLinks(markdown).sort()).toEqual([
    "missing file: missing-reference-fixture.md",
    "missing file: missing-terminology-fixture.md",
    "missing heading: #unreleased",
    "missing heading: ../CHANGELOG.md#webhook-examples",
    "missing heading: phantom-wiring-status.md#missing-heading-fixture",
  ]);
});
