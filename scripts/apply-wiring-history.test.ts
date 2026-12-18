import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { marked } from "marked";

const root = join(import.meta.dir, "..");
const docPath = join(root, "docs/apply-wiring-history.md");
const docUrl = pathToFileURL(docPath);
const doc = readFileSync(docPath, "utf8");
const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");

function documentedChange(text: string): string {
  return text.split("## Documented change")[1]?.split("\n## ")[0].replace(/\s+/g, " ") ?? "";
}

function currentResultNames(text: string): string[] {
  const resultList = documentedChange(text).match(
    /A readable vault yields\s+(.+?)\s+counts\s+and\s+missing\s+names\./,
  )?.[1];
  return (resultList?.match(/`?(?:present|missing)`?/g) ?? []).map((name) => name.replace(/`/g, ""));
}

function describesCurrentResults(text: string): boolean {
  const results = currentResultNames(text);
  return results.includes("present") && results.includes("missing");
}

test("wiring history puts the --rotate attempt before the retry without it", () => {
  const previous = doc.split("## Previous behavior")[1]?.split("\n## ")[0];
  expect(previous).toBeDefined();
  expect(previous).toMatch(
    /`phantom add <KEY> TODO_STACK_APPLY --rotate`,\s+then retried without\s+`--rotate`/,
  );
});

test("wiring history agrees with the changelog about the attempted command and fix", () => {
  const fix = changelog.split("## 0.2.1 (2026-10-16)")[1]?.split("\n## ")[0];
  expect(fix).toBeDefined();
  for (const detail of [
    "`phantom add <KEY> TODO_STACK_APPLY --rotate`",
    "`WireResult.envelopes`",
    "`present` and `missing`",
  ]) {
    expect(fix).toContain(detail);
    expect(doc).toContain(detail);
  }
  expect(fix).toContain("every call failed");
  expect(doc).toContain("Both attempts failed");
  expect(changelog).toContain("0.2.1 was tagged but its npm publish failed");
  expect(doc).toContain("not published to npm");
});

test("apply changelog entry separates failed historical attempts from current wiring", () => {
  const release = changelog.split("## 0.1.0 — 2026-04-19")[1]?.split("\n## ")[0];
  const entry = release?.split("\n").find((line) => line.startsWith("- **`stack apply [recipe-id]`**"));
  expect(entry).toBeDefined();
  for (const detail of [
    "Historically, wiring attempted to write a `TODO_STACK_APPLY` placeholder",
    "those calls failed",
    "the 0.2.1 fix above removed the attempts",
    "Wiring no longer attempts to write placeholder values",
    "it does not write to the vault or fill in missing values",
    "Provider setup may already store real values",
    "Missing names alone do not make apply fail; provider failures still do",
    "`phantom add <NAME>` from a trusted terminal",
  ]) {
    expect(entry).toContain(detail);
  }
});

test("historical marker is not presented as a usable credential", () => {
  expect(doc).toMatch(/`TODO_STACK_APPLY` was a dummy\s+value/);
  expect(doc).toContain("do not run it");
  expect(doc).toContain("not a usable");
  expect(doc).toContain("do not store it as a secret");
  expect(doc).toContain("`phantom add <NAME>` in a trusted terminal");
  for (const block of doc.matchAll(/```[\s\S]*?```/g)) {
    expect(block[0]).not.toContain("TODO_STACK_APPLY");
  }
});

test("wiring history distinguishes the old placeholder from current missing values", () => {
  const previous = doc.split("## Previous behavior")[1]?.split("\n## ")[0];
  const current = doc.split("## Documented change")[1];
  expect(previous).toMatch(/wiring attempted\s+`phantom add <KEY> TODO_STACK_APPLY --rotate`/);
  expect(previous).toContain("Both attempts failed");
  expect(current).toMatch(/does not write to the\s+vault or fill missing values/);
  expect(current).toMatch(/Provider setup can separately store real\s+credentials/);
  expect(current).toMatch(/obtain the real value from its provider and\s+run `phantom add <NAME>`/);
});

test("wiring history puts the historical placeholder command before the documented change", () => {
  const historicalCommand = doc.indexOf("`phantom add <KEY> TODO_STACK_APPLY --rotate`");
  const documentedChangeHeading = doc.indexOf("\n## Documented change\n");

  expect(historicalCommand).toBeGreaterThanOrEqual(0);
  expect(documentedChangeHeading).toBeGreaterThan(historicalCommand);
});

test("current behavior description includes both present and missing results", () => {
  expect(describesCurrentResults(doc)).toBe(true);
});

test("the current result guard fails when either result is omitted", () => {
  const sentence = "A readable vault yields present and missing counts and missing names.";
  expect(doc).toContain(sentence);

  const withoutPresent = doc.replace(sentence, "A readable vault yields missing counts and missing names.");
  const withoutMissing = doc.replace(sentence, "A readable vault yields present counts and missing names.");

  expect(describesCurrentResults(withoutPresent)).toBe(false);
  expect(describesCurrentResults(withoutMissing)).toBe(false);
});

test("history identifies the marker and records the zero-success count", () => {
  expect(doc).toMatch(/`TODO_STACK_APPLY` was a dummy\s+value/);
  expect(doc).toMatch(/Both attempts failed, so the old `envelopes`\s+count was always zero/);
});

function localLinks(markdown: string): string[] {
  const links: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === "link" && !/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(token.href)) {
      links.push(token.href);
    }
  });
  return links;
}

function headingAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  const parser = new marked.Parser();
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type !== "heading") return;
    const heading = token.tokens ? parser.parseInline(token.tokens, parser.textRenderer) : token.text;
    // GitHub-style IDs preserve hyphens and underscores and number repeated headings.
    const base = heading.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "").replace(/ /g, "-");
    let slug = base;
    for (let suffix = 1; anchors.has(slug); suffix++) slug = `${base}-${suffix}`;
    anchors.add(slug);
  });
  return anchors;
}

const anchorsByFile = new Map<string, Set<string>>();

function resolves(target: string): boolean {
  const url = new URL(target, docUrl);
  if (!statSync(url, { throwIfNoEntry: false })?.isFile()) return false;
  if (!url.hash) return true;
  let anchors = anchorsByFile.get(url.pathname);
  if (!anchors) {
    anchors = headingAnchors(readFileSync(url, "utf8"));
    anchorsByFile.set(url.pathname, anchors);
  }
  return anchors.has(decodeURIComponent(url.hash.slice(1)));
}

test("every relative reference resolves to a file and any fragment names a heading", () => {
  const links = localLinks(doc);
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    expect(resolves(link), `broken link: ${link}`).toBe(true);
  }
});

test("the offline check finds broken files and fragments in any relative link", () => {
  const fixture = [
    "[Release][release]",
    "[Sibling heading](apply-troubleshooting.md#missing-secrets-skipped-wiring-or-webhook-stubs)",
    "[Same page](#previous-behavior)",
    "[Missing file](missing-wiring-history-fixture.md)",
    "[Directory](../docs/)",
    "[Missing release](../CHANGELOG.md#missing-heading)",
    "[Missing sibling heading](apply-troubleshooting.md#missing-heading)",
    "[Missing same-page heading](#missing-heading)",
    "[External](https://example.invalid/missing.md)",
    "`[Code example](missing.md)`",
    "",
    "[release]: ../CHANGELOG.md?view=source#021-2026-10-16",
  ].join("\n");

  const links = localLinks(fixture);
  expect(links).toEqual([
    "../CHANGELOG.md?view=source#021-2026-10-16",
    "apply-troubleshooting.md#missing-secrets-skipped-wiring-or-webhook-stubs",
    "#previous-behavior",
    "missing-wiring-history-fixture.md",
    "../docs/",
    "../CHANGELOG.md#missing-heading",
    "apply-troubleshooting.md#missing-heading",
    "#missing-heading",
  ]);
  expect(links.filter((link) => !resolves(link))).toEqual([
    "missing-wiring-history-fixture.md",
    "../docs/",
    "../CHANGELOG.md#missing-heading",
    "apply-troubleshooting.md#missing-heading",
    "#missing-heading",
  ]);
});

test("heading anchors handle formatted and duplicate headings and ignore code blocks", () => {
  const markdown = "# `stack apply` wiring history\n\n## Fixed\n\n## Fixed\n\n```md\n# Fake\n```";
  expect(headingAnchors(markdown)).toEqual(new Set(["stack-apply-wiring-history", "fixed", "fixed-1"]));
});
