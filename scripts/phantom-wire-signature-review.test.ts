import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { extractMarkdownLinks, stripMarkdownCode } from "./repo-hygiene.ts";

const docUrl = new URL("../docs/phantom-wire-signature-review.md", import.meta.url);

function relativeLinks(markdown: string): string[] {
  const stripped = stripMarkdownCode(markdown);
  const links = extractMarkdownLinks(stripped);
  const referenceDefinitions = new Map<string, string>();

  for (const match of stripped.matchAll(/^\[([^\]]+)\]:\s*(\S+)$/gm)) {
    referenceDefinitions.set(match[1]!.trim().toLowerCase(), match[2]!);
  }

  for (const match of stripped.matchAll(/\[[^\]]+\]\[([^\]]+)\]/g)) {
    const target = referenceDefinitions.get(match[1]!.trim().toLowerCase());
    if (target) links.push(target);
  }

  return links.filter((target) => !/^(?:[/\\?])/i.test(target));
}

function markdownHeadingSlugs(markdown: string): Set<string> {
  const headings = new Set<string>();
  for (const match of stripMarkdownCode(markdown).matchAll(/^#{1,6}\s+(.+)$/gm)) {
    headings.add(match[1]!.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/ /g, "-"));
  }
  return headings;
}

function resolves(destination: string): boolean {
  const target = new URL(destination, docUrl);
  if (!statSync(target, { throwIfNoEntry: false })?.isFile()) return false;
  if (!target.hash) return true;
  return markdownHeadingSlugs(readFileSync(target, "utf8")).has(decodeURIComponent(target.hash.slice(1)));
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

test("Phantom signature review explicitly says the example does not implement signature verification", () => {
  const doc = readFileSync(docUrl, "utf8");
  expect(doc).toContain("does **not** implement signature verification");
  expect(doc).toContain("TODO(security)");
  expect(doc).toContain("unauthenticated until you add the provider's real verification step");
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
  expect(links).toEqual([valid[0], valid[2], ...broken, valid[1]]);
  expect(links.filter((destination) => !resolves(destination))).toEqual(broken);
});
