// Shared Markdown helpers for the scripts/*.test.ts doc checks. Each test file
// used to carry its own copy of these; one copy keeps every doc test on the
// same reading of links, heading anchors and release sections.
import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { marked, type Token } from "marked";
import { extractMarkdownLinks, resolveDocLink, stripMarkdownCode } from "./repo-hygiene.ts";

/** Number of non-overlapping occurrences of `needle` in `text`. */
export function occurrenceCount(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** Start offset of each non-overlapping occurrence of `needle` in `text`. */
export function occurrenceOffsets(text: string, needle: string): number[] {
  const offsets: number[] = [];
  let offset = text.indexOf(needle);
  while (offset !== -1) {
    offsets.push(offset);
    offset = text.indexOf(needle, offset + needle.length);
  }
  return offsets;
}

/** The `##` section that starts at this exact heading line; fails the test if it is absent. */
export function releaseSection(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`);
  expect(start, `missing heading: ${heading}`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + 1);
  const end = rest.slice(heading.length).search(/^## /m);
  return end === -1 ? rest : rest.slice(0, heading.length + end);
}

/**
 * GitHub-style heading anchors for a document (or its lexed tokens). Repeated
 * headings get `-1`, `-2`, ... suffixes; hyphens, underscores and combining
 * marks are kept.
 */
export function headingAnchors(markdown: string | Token[]): Set<string> {
  const anchors = new Set<string>();
  const tokens = typeof markdown === "string" ? marked.lexer(markdown) : markdown;
  marked.walkTokens(tokens, (token) => {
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

/** Link hrefs that marked parses, minus URLs with a scheme and site-absolute paths. */
export function localLinks(markdown: string): string[] {
  const links: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === "link" && !/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(token.href)) {
      links.push(token.href);
    }
  });
  return links;
}

/**
 * Inline link targets plus the targets of reference-style links
 * (`[text][label]` with a `[label]: target` definition), outside code.
 * Web URLs, site-absolute paths and bare queries are dropped; same-page
 * `#anchor` links are kept.
 */
export function relativeLinkTargets(markdown: string): string[] {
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

/** Repo-relative link targets of the doc at `docPath` that do not exist under `root`. */
export function missingRelativeTargets(root: string, docPath: string, markdown: string): string[] {
  return extractMarkdownLinks(stripMarkdownCode(markdown))
    .map((target) => target.split("?")[0] ?? target)
    .map((target) => resolveDocLink(docPath, target))
    .filter((target): target is string => target !== null)
    .filter((target) => !existsSync(resolve(root, target)));
}
