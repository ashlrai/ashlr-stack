import { describe, expect, it } from "bun:test";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { marked } from "marked";

// docs/apply-placeholder-operator-checklist.md absorbed the former operator
// check and operator impact docs. packages/core and packages/cli tests also
// read it, so keep the missing-name example as its first ```text block.
const docUrl = new URL("../docs/apply-placeholder-operator-checklist.md", import.meta.url);
const doc = readFileSync(docUrl, "utf8");
const guidance = doc.replace(/\s+/g, " ");
const repoRoot = realpathSync(new URL("../", import.meta.url));
const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");

// Check across wrapped lines and shell continuations, while keeping separately
// backtick-delimited commands and historical marker mentions apart.
const placeholderCommand = /\bphantom\s+add\b[^`]*\bTODO_STACK_APPLY\b/;

function examples(text: string): string[] {
  return [...text.matchAll(/```text\n([\s\S]*?)\n\s*```/g)].map((match) =>
    match[1]
      .split("\n")
      .map((line) => line.trim())
      .join("\n"),
  );
}

function relativeLinks(markdown: string): string[] {
  const targets: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === "link" && token.href && !/^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(token.href)) {
      targets.push(token.href);
    }
  });
  return targets;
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
      .replace(/[^\p{L}\p{N}\p{M}_ -]/gu, "")
      .replace(/ /g, "-");
    let anchor = base;
    let suffix = 1;
    while (anchors.has(anchor)) anchor = `${base}-${suffix++}`;
    anchors.add(anchor);
  });
  return anchors;
}

// Several links point into the same changelog. Parse each destination once.
const anchorsByFile = new Map<string, Set<string>>();

function resolvesInside(target: string, root: string): boolean {
  const file = new URL(target, docUrl);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  const realFile = realpathSync(file);
  const path = relative(root, realFile);
  if (isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`)) return false;
  if (!file.hash) return true;
  let anchors = anchorsByFile.get(realFile);
  if (!anchors) {
    anchors = headingAnchors(readFileSync(realFile, "utf8"));
    anchorsByFile.set(realFile, anchors);
  }
  return anchors.has(decodeURIComponent(file.hash.slice(1)));
}

describe("apply placeholder operator checklist", () => {
  it("keeps the current operator guidance free of placeholder write commands", () => {
    expect(doc).not.toMatch(placeholderCommand);
  });

  it.each([
    "`phantom add OPENAI_API_KEY TODO_STACK_APPLY`",
    "`phantom add OPENAI_API_KEY 'TODO_STACK_APPLY' --rotate`",
    "```sh\nphantom\tadd OPENAI_API_KEY TODO_STACK_APPLY\n```",
    "~~~bash\nphantom  add OPENAI_API_KEY TODO_STACK_APPLY\n~~~",
    "    phantom add OPENAI_API_KEY TODO_STACK_APPLY",
    "```bash\nphantom add OPENAI_API_KEY \\\n  TODO_STACK_APPLY\n```",
  ])("detects an unsafe command added to the current guidance: %s", (command) => {
    expect(`${doc}\n${command}`).toMatch(placeholderCommand);
  });

  it("allows prompted entry alongside a separate historical marker mention", () => {
    expect("Run `phantom add OPENAI_API_KEY`; never enter `TODO_STACK_APPLY`.").not.toMatch(
      placeholderCommand,
    );
  });

  it("uses the changelog's missing and unreadable inventory examples", () => {
    const samples = examples(doc);
    expect(samples).toHaveLength(2);
    const sourceSamples = examples(changelog);
    for (const sample of samples) expect(sourceSamples).toContain(sample);
    expect(samples[0]).toContain("not in Phantom: OPENAI_API_KEY");
    expect(samples[1]).toContain("phantom-wire skipped: openai");
  });

  it("resolves every relative Markdown link to a file and every fragment to a heading", () => {
    const targets = relativeLinks(doc);
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) {
      expect(resolvesInside(target, repoRoot), target).toBe(true);
    }
  });

  it("checks reference and same-page links, and ignores external links and code", () => {
    const target = "../CHANGELOG.md?view=source#unreleased";
    const samePage = "#older-releases-and-migration";
    const fixture = [
      "[Changelog][release]",
      `[Same page](${samePage})`,
      "[External](https://example.invalid/missing.md)",
      "`[Code](missing.md)`",
      "",
      `[release]: ${target}`,
    ].join("\n");
    expect(relativeLinks(fixture)).toEqual([target, samePage]);
    for (const link of relativeLinks(fixture)) expect(resolvesInside(link, repoRoot)).toBe(true);
  });

  it("rejects broken links, directory links, and files outside the root", () => {
    expect(resolvesInside("missing-operator-checklist-fixture.md", repoRoot)).toBe(false);
    expect(resolvesInside("../docs/", repoRoot)).toBe(false);
    const docsRoot = realpathSync(new URL(".", docUrl));
    expect(resolvesInside("../CHANGELOG.md", docsRoot)).toBe(false);
  });

  it("resolves fragments in any linked Markdown file, including encoded and same-page fragments", () => {
    for (const target of [
      "../CHANGELOG.md#021-2026-10-16",
      "apply-placeholder-migration.md#verification-checklist",
      "#check-secrets-after-stack-apply",
      "#older-releases-and-%6Digration",
    ]) {
      expect(resolvesInside(target, repoRoot), target).toBe(true);
    }
  });

  it("rejects fragments that do not name a heading in their destination file", () => {
    for (const target of [
      "../CHANGELOG.md#older-releases-and-migration",
      "apply-placeholder-migration.md#missing-heading-fixture",
      "#unreleased",
    ]) {
      expect(resolvesInside(target, repoRoot), target).toBe(false);
    }
  });

  it("recognizes duplicate headings and ignores headings inside code fences", () => {
    const fixture = "## Example\n\n```md\n## Not a heading\n```\n\n## Example\n";
    expect(headingAnchors(fixture)).toEqual(new Set(["example", "example-1"]));
  });

  it("identifies TODO_STACK_APPLY as a historical marker in the checklist", () => {
    expect(guidance).toContain("Historical wiring tried to store the marker `TODO_STACK_APPLY`");
  });

  it("identifies the historical failure without giving a command to create a placeholder", () => {
    expect(changelog).toContain("TODO_STACK_APPLY --rotate");
    expect(doc).toContain("`TODO_STACK_APPLY`");
    expect(guidance).toContain("old `envelopes` count was always 0");
    expect(guidance).toContain("Do not use the marker as a secret value");
    expect(guidance).toContain("Automation can pass the real credential");
    expect(doc).not.toMatch(/phantom add[^\n`]*TODO_STACK_APPLY/);
    expect(guidance).toContain("Enter the real value when prompted");
  });

  it("preserves the changelog's uncertainty and scope", () => {
    expect(changelog).toContain("including providers that failed");
    expect(guidance).toContain("including failed providers");
    expect(changelog).toContain(
      "a missing name does not itself fail apply, while provider failures do",
    );
    expect(guidance).toContain("Missing names alone do not fail apply. Provider failures do");
    expect(guidance).toContain("The changelog gives no procedure for updating consumers");
    expect(guidance).toContain("or identifying and replacing any existing placeholders");
    expect(doc).toContain("`--noWire` skips both name checks and webhook stubs");
  });

  it("gives operators and agents CLI commands to check the vault and service health", () => {
    expect(doc).toContain("`phantom list --json`");
    expect(doc).toContain("`phantom add <NAME> --stdin`");
    expect(doc).toContain("`stack doctor --json`");
  });
});
