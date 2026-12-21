// Shared CHANGELOG.md parsing helpers for the changelog-*.test.ts files. Each
// test file used to carry its own copy of these; one copy keeps the fixtures'
// expectations tied to a single reading of the Markdown.
import { expect } from "bun:test";
import { marked, type Token, type Tokens } from "marked";

/** A released `##` heading: `0.1.0 (date)` or `[0.1.0] — date`, never `Unreleased`. */
export const RELEASE_HEADING = /^(?:\[\d+\.\d+\.\d+\]|\d+\.\d+\.\d+)(?:\s|$)/;

export type Version = { heading: string; body: Token[]; raw: string };

/** Released versions in source order; `raw` is the body's exact source text. */
export function parseVersions(markdown: string): Version[] {
  const versions: Version[] = [];
  let current: Version | null = null;
  for (const token of marked.lexer(markdown)) {
    if (token.type === "heading" && token.depth <= 2) {
      current =
        token.depth === 2 && RELEASE_HEADING.test(token.text)
          ? { heading: token.text, body: [], raw: "" }
          : null;
      if (current) versions.push(current);
    } else if (current) {
      current.body.push(token);
      current.raw += token.raw;
    }
  }
  return versions;
}

/** Text of each top-level list item in these tokens. */
export const itemTexts = (body: Token[]): string[] =>
  body.flatMap((t) => (t.type === "list" ? t.items.map((i: { text: string }) => i.text) : []));

/** Every top-level list item in the document, in source order. */
export function listItems(markdown: string): Tokens.ListItem[] {
  return marked
    .lexer(markdown)
    .filter((t): t is Tokens.List => t.type === "list")
    .flatMap((list) => list.items);
}

/** Top-level list items under the `##` heading with exactly this text; fails the test if it is absent. */
export function versionListItems(markdown: string | Token[], version: string): Tokens.ListItem[] {
  const tokens = typeof markdown === "string" ? marked.lexer(markdown) : markdown;
  const start = tokens.findIndex(
    (t) => t.type === "heading" && t.depth === 2 && t.text === version,
  );
  expect(start).toBeGreaterThanOrEqual(0);
  const end = tokens.findIndex((t, i) => i > start && t.type === "heading" && t.depth <= 2);
  return tokens
    .slice(start + 1, end === -1 ? undefined : end)
    .filter((t): t is Tokens.List => t.type === "list")
    .flatMap((list) => list.items);
}

/** Every token of this type inside one token tree (child `tokens` only), in source order. */
export function findTokens<T extends Token["type"]>(
  tokens: Token[],
  type: T,
): Extract<Token, { type: T }>[] {
  return tokens.flatMap((t) => {
    const children = (t as { tokens?: Token[] }).tokens ?? [];
    const own = t.type === type ? [t as Extract<Token, { type: T }>] : [];
    return [...own, ...findTokens(children, type)];
  });
}

/** Every top-level bullet's text under each `##`/`###` heading, in source order. */
export function entriesBySection(markdown: string): Record<string, string[]> {
  const sections: Record<string, string[]> = {};
  let key = "";
  let h2 = "";
  for (const token of marked.lexer(markdown) as Token[]) {
    if (token.type === "heading" && token.depth >= 2) {
      if (token.depth === 2) h2 = token.text;
      key = token.depth === 2 ? h2 : `${h2} / ${token.text}`;
      sections[key] = [];
    } else if (token.type === "list" && key) {
      sections[key].push(...token.items.map((i: { text: string }) => i.text.trim()));
    }
  }
  return sections;
}

export type Section = { heading: string; entries: string[] };

/** Each `###` section with its list entries, in source order. */
export function parseSections(markdown: string): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const token of marked.lexer(markdown)) {
    if (token.type === "heading") {
      current = token.depth === 3 ? { heading: token.text, entries: [] } : null;
      if (current) sections.push(current);
    } else if (token.type === "list" && current) {
      current.entries.push(...(token as Tokens.List).items.map((item) => item.text));
    }
  }
  return sections;
}

/** Versions (e.g. "0.3.0") that appear in more than one `##` release heading. */
export function duplicateVersions(markdown: string): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const token of marked.lexer(markdown)) {
    if (token.type !== "heading" || token.depth !== 2) continue;
    const match = token.text.match(/^\[?(\d+\.\d+\.\d+)\]?(?:\s|$)/);
    if (!match) continue;
    if (seen.has(match[1])) duplicates.add(match[1]);
    seen.add(match[1]);
  }
  return [...duplicates];
}

/** Release headings (or `null`) that contain a `stack apply` entry. */
export function historicalApplyReleases(markdown: string): (string | null)[] {
  let release: string | null = null;
  const releases: (string | null)[] = [];
  for (const token of marked.lexer(markdown)) {
    if (token.type === "heading" && token.depth <= 2) {
      release = token.depth === 2 && RELEASE_HEADING.test(token.text) ? token.text : null;
    }
    if (token.type === "list") {
      for (const item of token.items) {
        if (item.raw.startsWith("- **`stack apply [recipe-id]`**")) releases.push(release);
      }
    }
  }
  return releases;
}
