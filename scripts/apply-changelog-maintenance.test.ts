import { describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { marked } from "marked";
import { headingAnchors } from "./markdown-test-helpers.ts";

const root = join(import.meta.dir, "..");
const docPath = join(root, "docs/apply-changelog-reader-guide.md");
const doc = readFileSync(docPath, "utf8");
const maintenance = doc.split("\n## Maintaining these notes\n")[1]?.split("\n## ")[0] ?? "";

function localMarkdownLinks(markdown: string): string[] {
  const links: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type !== "link" || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(token.href)) return;
    if (!(token.href.split("#")[0] ?? "").endsWith(".md")) return;
    links.push(token.href);
  });
  return links;
}

function brokenLocalMarkdownLinks(markdown: string): string[] {
  const broken: string[] = [];
  for (const href of localMarkdownLinks(markdown)) {
    const [path, fragment] = href.split("#");
    const target = resolve(dirname(docPath), path as string);
    if (!statSync(target, { throwIfNoEntry: false })?.isFile()) {
      broken.push(`missing file: ${href}`);
      continue;
    }
    if (!fragment) continue;
    const headings = headingAnchors(new marked.Lexer().blockTokens(readFileSync(target, "utf8")));
    if (!headings.has(decodeURIComponent(fragment))) broken.push(`missing heading: ${href}`);
  }
  return broken;
}

describe("apply changelog maintenance links", () => {
  test("keeps the folded maintenance section in the reader guide", () => {
    expect(maintenance).toContain("For maintainers editing the release notes.");
    expect(maintenance).toContain("diff -u CHANGELOG.md packages/site/src/data/CHANGELOG.md");
  });

  test("every local Markdown file target resolves from the document directory", () => {
    const links = localMarkdownLinks(maintenance);
    expect(links.length).toBeGreaterThan(0);
    expect(links).toContain("../CHANGELOG.md#021-2026-10-16");
    expect(links).toContain("../packages/site/src/data/CHANGELOG.md#021-2026-10-16");
    expect(links).toContain("changelog-mirroring.md#maintainer-rule");
    expect(brokenLocalMarkdownLinks(maintenance)).toEqual([]);
  });
});
