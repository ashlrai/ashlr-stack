import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { marked } from "marked";

const ROOT = resolve(import.meta.dir, "..", "..", "..");
const DOC = resolve(ROOT, "docs/phantom-wire-example-caveats.md");

function relativeMarkdownLinks(markdown: string): string[] {
  const destinations: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (
      token.type === "link" &&
      token.href &&
      !/^(?:[a-z][a-z\d+.-]*:|[/#?])/i.test(token.href)
    ) {
      destinations.push(token.href);
    }
  });
  return destinations;
}

test("docs/phantom-wire-example-caveats.md resolves every local Markdown link from its directory", () => {
  const markdown = readFileSync(DOC, "utf8");
  const links = relativeMarkdownLinks(markdown);

  expect(links.length).toBeGreaterThan(0);

  const broken = links.filter((target) => {
    const fileTarget = decodeURIComponent(target.split(/[?#]/, 1)[0] ?? "");
    if (!fileTarget.toLowerCase().endsWith(".md")) return false;
    return !statSync(resolve(dirname(DOC), fileTarget), { throwIfNoEntry: false })?.isFile();
  });

  expect(broken).toEqual([]);
});
