import { describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const docUrl = new URL("../docs/apply-changelog-reader-glossary.md", import.meta.url);
const doc = readFileSync(docUrl, "utf8");
const flat = doc.replace(/\s+/g, " ");
const sources = ["CHANGELOG.md", "packages/site/src/data/CHANGELOG.md"];
const read = (path: string) => readFileSync(join(root, path), "utf8");
const section = (heading: string) => doc.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0] ?? "";
const glossaryRows = () =>
  section("Other words in the entries")
    .split("\n")
    .filter((line) => line.startsWith("| ") && !line.startsWith("| Word ") && !line.startsWith("| --- "));

function stripMarkdownCode(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ");
}

function githubSlug(heading: string): string {
  return heading
    .replace(/<!--.*?-->/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M} -]/gu, "")
    .replace(/ /g, "-");
}

function headingAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  const counts = new Map<string, number>();
  let inFence = false;

  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const match = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
    if (!match) continue;

    const base = githubSlug(match[1] ?? "");
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    anchors.add(seen === 0 ? base : `${base}-${seen}`);
  }

  return anchors;
}

type MarkdownLink = { target: string };

function normalizeReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function extractLocalMarkdownLinks(markdown: string): MarkdownLink[] {
  const stripped = stripMarkdownCode(markdown);
  const references = new Map<string, string>();

  for (const line of stripped.split(/\r?\n/)) {
    const match = line.match(/^\s{0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+.*)?$/);
    if (!match) continue;
    references.set(normalizeReferenceLabel(match[1] ?? ""), match[2] ?? "");
  }

  const links: MarkdownLink[] = [];

  for (const match of stripped.matchAll(/(?<!!)\[[^\]]*\]\((\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*)\)/g)) {
    const target = match[2] ?? "";
    if (target) links.push({ target });
  }

  for (const match of stripped.matchAll(/(?<!!)\[([^\]]+)\]\[([^\]]*)\]/g)) {
    const text = match[1] ?? "";
    const label = match[2] ? match[2] : text;
    const target = references.get(normalizeReferenceLabel(label));
    if (target) links.push({ target });
  }

  for (const match of stripped.matchAll(/(?<![!\]])\[([^\]]+)\](?!\(|\[|:)/g)) {
    const label = normalizeReferenceLabel(match[1] ?? "");
    const target = references.get(label);
    if (target) links.push({ target });
  }

  return links.filter(({ target }) => !/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(target));
}

function checkRelativeLinks(
  markdown: string,
  document: URL = docUrl,
): { checked: number; broken: string[] } {
  const links = extractLocalMarkdownLinks(markdown);
  const broken: string[] = [];

  for (const { target: href } of links) {
    const target = new URL(href, document);
    if (!statSync(target, { throwIfNoEntry: false })?.isFile()) {
      broken.push(`missing file: ${href}`);
      continue;
    }
    if (target.hash) {
      const contents = target.pathname === document.pathname ? markdown : readFileSync(target, "utf8");
      if (!headingAnchors(contents).has(decodeURIComponent(target.hash.slice(1)))) {
        broken.push(`missing heading: ${href}`);
      }
    }
  }

  return { checked: links.length, broken };
}

describe("apply changelog reader glossary", () => {
  test("identifies the placeholder as a dummy value, not a secret name or credential", () => {
    const placeholder = section("The placeholder").trim().split(/\n\s*\n/)[0].replace(/\s+/g, " ");
    expect(placeholder).toContain("The placeholder is `TODO_STACK_APPLY`");
    expect(placeholder).toContain("historical dummy value");
    expect(placeholder).toContain("not a secret name");
    expect(placeholder).toContain("not a usable credential");
  });

  test("explains that older wiring tried to add it, and that every attempt failed", () => {
    const placeholder = section("The placeholder").replace(/\s+/g, " ");
    expect(placeholder).toContain("Older wiring tried to add it to Phantom");
    expect(placeholder).toContain("phantom add <KEY> TODO_STACK_APPLY --rotate");
    expect(placeholder).toContain("every attempt failed and nothing was stored");
    expect(placeholder).toContain("Current `stack apply` never writes placeholders");
  });

  test("its claims match the 0.2.1 and Unreleased entries in both changelogs", () => {
    const [repository, site] = sources.map(read);
    expect(repository).toBe(site);
    for (const path of sources) {
      const text = read(path);
      expect(text, path).toContain("`stack apply` stops attempting to write placeholder secrets.");
      expect(text, path).toContain("phantom add <KEY> TODO_STACK_APPLY --rotate");
      expect(text, path).toContain("`WireResult.envelopes` is replaced by");
      expect(text, path).toContain("`stack apply` does not create placeholder secrets.");
    }
  });

  test("defines each word it names and points agents at a CLI and typed result", () => {
    for (const term of ["`envelopes`", "`skipped`", "`--noWire`"]) {
      expect(doc, term).toContain(`| ${term} |`);
    }
    expect(flat).toContain("phantom add <NAME>");
    expect(flat).toContain("stack apply --help");
    expect(flat).toContain("typed `WireResult`");
    expect(flat).toContain("bun test scripts/apply-changelog-reader-glossary.test.ts");
  });

  test("every glossary term has a nonempty plain-language explanation", () => {
    for (const row of glossaryRows()) {
      const cells = row.split("|").map((cell) => cell.trim());
      const term = cells[1] ?? "";
      const explanation = cells[2] ?? "";
      expect(term, `Expected a glossary term in row: ${row}`).not.toBe("");
      expect(explanation, `Expected a nonempty explanation for ${term || "glossary term"}`).not.toBe("");
    }
  });

  test.each(["present", "missing"])("defines `%s` in the glossary", (term) => {
    const row = glossaryRows().find((line) => line.startsWith(`| \`${term}\` |`));
    const definition = row?.split("|")[2]?.trim() ?? "";
    expect(definition, `Expected a definition for \`${term}\``).not.toBe("");
  });

  test("links resolve and the docs index lists the glossary", () => {
    const { checked, broken } = checkRelativeLinks(doc);
    expect(checked).toBeGreaterThan(0);
    expect(broken).toEqual([]);
    expect(read("docs/README.md")).toContain("(apply-changelog-reader-glossary.md)");
  });

  test("local-link checks resolve relative Markdown targets from the glossary document path offline", () => {
    const missing = "./missing-apply-changelog-reader-glossary-fixture.md#next-step";
    const markdown = [
      "[Guide](apply-changelog-reader-guide.md#where-to-read-it)",
      "[Changelog][release]",
      "[Missing note][missing]",
      "## What to do",
      "[Same page](#what-to-do)",
      "[External](https://example.invalid/missing.md#ignored)",
      "",
      "[release]: ../CHANGELOG.md#unreleased",
      `[missing]: ${missing}`,
    ].join("\n");

    expect(checkRelativeLinks(markdown)).toEqual({
      checked: 4,
      broken: [`missing file: ${missing}`],
    });
  });

  test("resolves heading fragments, reference links and same-page links offline", () => {
    const markdown = [
      "## A `stack apply` heading",
      "## A `stack apply` heading",
      "[Guide](apply-changelog-reader-guide.md#where-to-read-it)",
      "[Changelog][release]",
      "[Site copy](../packages/site/src/data/CHANGELOG.md#unreleased)",
      "[Repeated heading](#a-stack-apply-heading-1)",
      "[External](https://example.invalid/missing.md#missing)",
      "`[Code example](missing.md)`",
      "",
      '[release]: ../CHANGELOG.md?view=source#%75nreleased "Release notes"',
    ].join("\n");
    expect(checkRelativeLinks(markdown)).toEqual({ checked: 4, broken: [] });
  });

  test("reports missing files, directory targets and missing headings", () => {
    const markdown = [
      "[Missing file](missing-glossary-fixture.md#heading)",
      "[Directory](../docs/)",
      "[Missing heading](../CHANGELOG.md#missing-glossary-heading)",
      "[Missing same-page heading](#code-only-heading)",
      "",
      "```md",
      "## Code only heading",
      "```",
    ].join("\n");
    expect(checkRelativeLinks(markdown)).toEqual({
      checked: 4,
      broken: [
        "missing file: missing-glossary-fixture.md#heading",
        "missing file: ../docs/",
        "missing heading: ../CHANGELOG.md#missing-glossary-heading",
        "missing heading: #code-only-heading",
      ],
    });
  });
});
