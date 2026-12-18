import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { marked } from "marked";

const docUrl = new URL("../docs/phantom-wire-signature-review.md", import.meta.url);

function relativeLinks(markdown: string): string[] {
  const links: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === "link" && !/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(token.href)) {
      links.push(token.href);
    }
  });
  return links;
}

function resolves(destination: string): boolean {
  const target = new URL(destination, docUrl);
  if (!statSync(target, { throwIfNoEntry: false })?.isFile()) return false;
  if (!target.hash) return true;

  const headings = new Set<string>();
  marked.walkTokens(marked.lexer(readFileSync(target, "utf8")), (token) => {
    if (token.type === "heading") {
      headings.add(token.text.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/ /g, "-"));
    }
  });
  return headings.has(decodeURIComponent(target.hash.slice(1)));
}

test("Phantom signature review links resolve to local files and headings offline", () => {
  const links = relativeLinks(readFileSync(docUrl, "utf8"));
  expect(links.length).toBeGreaterThan(0);
  for (const destination of links) {
    expect(resolves(destination), `Broken link in Phantom signature review: ${destination}`).toBe(
      true,
    );
  }
});

test("signature review link check detects missing files, directories and headings", () => {
  const broken = [
    "./missing-signature-review-fixture.md#example",
    "../docs/",
    "phantom-wiring-status.md#missing-signature-review-heading",
    "#missing-signature-review-heading",
  ];
  const valid = [
    "phantom-wiring-status.md#webhook-examples",
    "../CHANGELOG.md?view=source#unreleased",
    "#phantom-wire-signature-review",
  ];
  const fixture = [
    `[Sibling file](${valid[0]})`,
    "[Changelog][release]",
    `[Same page](${valid[2]})`,
    "[External](https://example.invalid/missing.md)",
    "`[Code example](missing.md)`",
    "```md\n[Code example](missing.md)\n```",
    ...broken.map((destination) => `[Broken](${destination})`),
    "",
    `[release]: ${valid[1]}`,
  ].join("\n");

  const links = relativeLinks(fixture);
  expect(links).toEqual([...valid, ...broken]);
  expect(links.filter((destination) => !resolves(destination))).toEqual(broken);
});
