import { describe, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const guideUrl = new URL("docs/apply-wiring-terminology.md", root);
const doc = readFileSync(guideUrl, "utf8");

function relativeMarkdownFileLinks(markdown: string): string[] {
  const destinations = [
    ...markdown.matchAll(/!?\[[^\]]*\]\(\s*<?([^\s)>]+)>?(?:\s+[^)]*)?\)/g),
    ...markdown.matchAll(/^\s{0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/gm),
  ];

  return destinations
    .map((match) => match[1])
    .filter((target) => !/^(?:[a-z][a-z\d+.-]*:|\/|#|\?)/i.test(target))
    .map((target) => target.split(/[?#]/, 1)[0])
    .filter((target) => target.endsWith(".md"));
}

describe("apply wiring terminology doc", () => {
  test("links to the current guide and changelog copies", () => {
    expect(doc).toContain("](apply-placeholder-terminology.md)");
    expect(doc).toContain("](../CHANGELOG.md)");
    expect(doc).toContain("](../packages/site/src/data/CHANGELOG.md)");
  });

  test("every relative Markdown file link resolves within the repository", () => {
    const links = relativeMarkdownFileLinks(doc);
    expect(links).toEqual([
      "apply-placeholder-terminology.md",
      "../CHANGELOG.md",
      "../packages/site/src/data/CHANGELOG.md",
    ]);

    for (const link of links) {
      const url = new URL(link, guideUrl);
      expect(statSync(url, { throwIfNoEntry: false })?.isFile(), `Broken relative Markdown file link: ${link}`).toBe(true);
    }
  });
});
