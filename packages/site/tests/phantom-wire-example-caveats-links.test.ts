import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { marked } from "marked";

const ROOT = resolve(import.meta.dir, "..", "..", "..");
const DOC = resolve(ROOT, "docs/phantom-wire-example-caveats.md");

type RelativeMarkdownLink = {
  text: string;
  target: string;
};

function relativeMarkdownLinks(markdown: string): RelativeMarkdownLink[] {
  const destinations: RelativeMarkdownLink[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (
      token.type === "link" &&
      token.href &&
      !/^(?:[a-z][a-z\d+.-]*:|[/#?])/i.test(token.href)
    ) {
      destinations.push({ text: token.text, target: token.href });
    }
  });
  return destinations;
}

function brokenRelativeFileLinks(markdown: string, document: string): string[] {
  return relativeMarkdownLinks(markdown)
    .filter(({ target }) => {
      const fileTarget = decodeURIComponent(target.split(/[?#]/, 1)[0] ?? "");
      if (!fileTarget.toLowerCase().endsWith(".md")) return false;
      return !statSync(resolve(dirname(document), fileTarget), { throwIfNoEntry: false })?.isFile();
    })
    .map(({ text, target }) => `[${text}](${target})`);
}

test("docs/phantom-wire-example-caveats.md resolves every local Markdown file link from its directory", () => {
  const markdown = readFileSync(DOC, "utf8");
  const links = relativeMarkdownLinks(markdown);

  expect(links.length).toBeGreaterThan(0);
  expect(brokenRelativeFileLinks(markdown, DOC)).toEqual([]);
});

test("the caveats local-link check reports the broken Markdown link text and target", () => {
  const missing = "./missing-phantom-wire-example-caveats-fixture.md#next-step";
  const markdown = [
    "[Wiring guide](./phantom-wiring-status.md#webhook-examples)",
    "[Missing note][missing]",
    "[Same page](#one-obvious-next-step)",
    "[External](https://example.invalid/guide)",
    "",
    `[missing]: ${missing}`,
  ].join("\n");

  expect(brokenRelativeFileLinks(markdown, DOC)).toEqual([`[Missing note](${missing})`]);
});
