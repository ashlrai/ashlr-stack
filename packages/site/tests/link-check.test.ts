import { expect, test } from "bun:test";
import { marked } from "marked";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..", "..");
const APPLY_HISTORY_LOCATION = join(ROOT, "docs/apply-history-location.md");

function githubSlug(heading: string): string {
  return heading
    .replace(/<!--.*?-->/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} -]/gu, "")
    .replace(/ /g, "-");
}

function headingAnchors(filePath: string): Set<string> {
  const anchors = new Set<string>();
  const counts = new Map<string, number>();
  let inFence = false;
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    if (/^(`{3,}|~{3,})/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
    if (m) {
      const base = githubSlug(m[1]);
      const seen = counts.get(base) ?? 0;
      counts.set(base, seen + 1);
      anchors.add(seen === 0 ? base : `${base}-${seen}`);
    }
    for (const id of line.matchAll(/\bid=["']([^"']+)["']/g)) anchors.add(id[1]);
  }
  return anchors;
}

function collectMarkdown(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__fixtures__") continue;
      out.push(...collectMarkdown(abs));
    } else if (entry.name.endsWith(".md")) {
      out.push(abs);
    }
  }
  return out;
}

test("relative markdown links and anchors resolve across shipped docs", () => {
  const files = [
    "README.md",
    "STACK.md",
    "CONTRIBUTING.md",
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    "CODE_OF_CONDUCT.md",
    "SUPPORT.md",
    "SECURITY.md",
    ".github/copilot-instructions.md",
    ".github/pull_request_template.md",
    ".cursor/rules/agents.mdc",
    "packages/core/README.md",
    "packages/cli/README.md",
    "packages/mcp/README.md",
    "packages/plugin/README.md",
    ...collectMarkdown(join(ROOT, "packages/plugin/commands")).map((p) => relative(ROOT, p)),
    "packages/site/README.md",
    "packages/telemetry-worker/README.md",
    ...collectMarkdown(join(ROOT, "docs"))
      .filter((p) => p !== APPLY_HISTORY_LOCATION)
      .map((p) => relative(ROOT, p)),
    ...collectMarkdown(join(ROOT, "scripts")).map((p) => relative(ROOT, p)),
    ...collectMarkdown(join(ROOT, "templates")).map((p) => relative(ROOT, p)),
  ].map((rel) => join(ROOT, rel));

  expect(files.length).toBeGreaterThan(20);
  expect(checkLinks(files).broken).toEqual([]);
});

function checkLinks(files: string[]): { broken: string[]; fileLinks: number } {
  const anchorCache = new Map<string, Set<string>>();
  const broken: string[] = [];
  let fileLinks = 0;

  for (const file of files) {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    let inFence = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^(`{3,}|~{3,})/.test(line.trim())) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const stripped = line.replace(/`[^`]*`/g, "");
      for (const m of stripped.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const target = m[1];
        if (/^(https?:|mailto:|tel:|data:)/.test(target)) continue;
        const [filePart, anchor] = target.split("#");
        if (filePart) fileLinks++;
        const targetPath = filePart ? resolve(dirname(file), filePart) : file;
        if (!existsSync(targetPath)) {
          broken.push(`${relative(ROOT, file)}:${i + 1} -> missing target ${target}`);
          continue;
        }
        if (!anchor || !statSync(targetPath).isFile()) continue;
        const lineRef = anchor.match(/^L(\d+)(?:-L(\d+))?$/);
        if (lineRef) {
          const total = readFileSync(targetPath, "utf8").split(/\r?\n/).length;
          const start = Number(lineRef[1]);
          const end = lineRef[2] ? Number(lineRef[2]) : start;
          if (start < 1 || end > total || start > end) {
            broken.push(`${relative(ROOT, file)}:${i + 1} -> out-of-range line ${target}`);
          }
          continue;
        }
        if (!anchorCache.has(targetPath)) anchorCache.set(targetPath, headingAnchors(targetPath));
        const anchors = anchorCache.get(targetPath)!;
        if (!anchors.has(anchor) && !anchors.has(decodeURIComponent(anchor))) {
          broken.push(
            `${relative(ROOT, file)}:${i + 1} -> missing anchor #${anchor} in ${relative(ROOT, targetPath)}`,
          );
        }
      }
    }
  }

  return { broken, fileLinks };
}

test("relative file links and anchors resolve in docs/apply-history-location.md", () => {
  expectRelativeFileLinksInsideRepo(APPLY_HISTORY_LOCATION);
  const { broken, fileLinks } = checkLinks([APPLY_HISTORY_LOCATION]);
  expect(fileLinks).toBeGreaterThan(0);
  expect(broken).toEqual([]);
});

function checkRelativeFileLinksInsideRepo(
  doc: string,
  markdown = readFileSync(doc, "utf8"),
): { fileLinks: number; broken: string[] } {
  const repo = realpathSync(ROOT);
  const targets: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type !== "link" || !token.href || /^(?:[a-z][a-z\d+.-]*:|[\/#?])/i.test(token.href)) {
      return;
    }
    targets.push(token.href);
  });

  const broken: string[] = [];
  for (const target of targets) {
    const path = resolve(dirname(doc), decodeURIComponent(target.split(/[?#]/, 1)[0]));
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      broken.push(`missing file: ${target}`);
      continue;
    }
    const location = relative(repo, realpathSync(path));
    const outsideRepo = isAbsolute(location) || location === ".." || location.startsWith(`..${sep}`);
    if (outsideRepo) broken.push(`outside repository: ${target}`);
  }
  return { fileLinks: targets.length, broken };
}

function expectRelativeFileLinksInsideRepo(doc: string, markdown = readFileSync(doc, "utf8")): void {
  const { fileLinks, broken } = checkRelativeFileLinksInsideRepo(doc, markdown);
  expect(fileLinks).toBeGreaterThan(0);
  expect(broken).toEqual([]);
}

test("relative file links in docs/phantom-wire-example-review.md resolve inside the repository", () => {
  expectRelativeFileLinksInsideRepo(join(ROOT, "docs/phantom-wire-example-review.md"));
});

test("relative file links in docs/phantom-wire-example-caveats.md resolve inside the repository", () => {
  expectRelativeFileLinksInsideRepo(join(ROOT, "docs/phantom-wire-example-caveats.md"));
});

test("relative file link check reports a missing Markdown fixture target", () => {
  const fixture = join(ROOT, "packages/site/tests/__fixtures__/relative-file-links.md");
  expect(checkRelativeFileLinksInsideRepo(fixture)).toEqual({
    fileLinks: 2,
    broken: ["missing file: ./missing-target.md"],
  });
});

test("relative file links in docs/apply-wiring-history.md resolve inside the repository", () => {
  expectRelativeFileLinksInsideRepo(join(ROOT, "docs/apply-wiring-history.md"));
});

test("relative file links in docs/phantom-wire-signature-status.md resolve inside the repository", () => {
  expectRelativeFileLinksInsideRepo(join(ROOT, "docs/phantom-wire-signature-status.md"));
});

test.each([
  "docs/apply-changelog-reader-guide.md",
  "docs/site-apply-change-reference.md",
  "docs/README.md",
  "docs/phantom-wire-signature-note.md",
  "docs/phantom-wire-signature-review.md",
  "docs/phantom-wire-example-annotation.md",
  "docs/phantom-wire-example-trust.md",
  "docs/changelog-apply-reader-questions.md",
  "docs/apply-changelog-reader-glossary.md",
  "docs/changelog-placeholder-timeline.md",
  "docs/apply-placeholder-change-summary.md",
  "docs/apply-placeholder-history.md",
  // The former site-changelog-placeholder-timeline.md is now part of this guide.
  "docs/site-changelog-review.md",
  "docs/phantom-wiring-status.md",
  "docs/phantom-wire-data-flow.md",
  "docs/apply-placeholder-upgrade-questions.md",
  // The former apply-migration-questions.md is now part of this guide.
  "docs/apply-placeholder-migration.md",
  // docs/apply-placeholder-terminology.md absorbed the former
  // docs/apply-wiring-terminology.md guide; keep its offline repo-relative link
  // coverage here.
  "docs/apply-placeholder-terminology.md",
  "docs/phantom-wire-assumptions.md",
  "docs/phantom-wire-review-questions.md",
])(
  "relative file links in %s resolve inside the repository",
  (doc) => {
    expectRelativeFileLinksInsideRepo(join(ROOT, doc));
  },
);

test("the reader guide link check reports a missing relative file in a fixture", () => {
  const guide = join(ROOT, "docs/apply-changelog-reader-guide.md");
  const fixture = "[Changelog](../CHANGELOG.md#unreleased)";
  const missing = "./missing-reader-guide-fixture.md#section";

  expectRelativeFileLinksInsideRepo(guide, fixture);
  expect(() =>
    expectRelativeFileLinksInsideRepo(guide, `${fixture}\n\n[Missing](${missing})`),
  ).toThrow(missing);
});

test("the migration guide link check handles reference links offline and rejects missing files and directories", () => {
  const guide = join(ROOT, "docs/apply-placeholder-migration.md");
  const fixture = [
    "[Changelog][release]",
    "[Questions](#migration-questions)",
    "[External](https://example.com/guide.md)",
    "",
    "[release]: ../CHANGELOG.md#unreleased",
  ].join("\n");
  expectRelativeFileLinksInsideRepo(guide, fixture);

  const brokenFixture = [
    fixture,
    "",
    "[Missing][missing]",
    "[Directory](../docs/)",
    "",
    "[missing]: ./missing-migration-guide.md#section",
  ].join("\n");
  expect(checkRelativeFileLinksInsideRepo(guide, brokenFixture)).toEqual({
    fileLinks: 3,
    broken: ["missing file: ./missing-migration-guide.md#section", "missing file: ../docs/"],
  });
});

// The docs pages are .astro, which the markdown checks above do not read. A raw
// <h2> gets no generated id, so every in-site anchor needs an explicit id="".
test("in-site /docs links and anchors in .astro pages resolve", () => {
  const dir = resolve(ROOT, "packages/site/src/pages/docs");
  const pages = new Map(
    readdirSync(dir)
      .filter((name) => name.endsWith(".astro"))
      .map((name) => [name.replace(/\.astro$/, ""), readFileSync(resolve(dir, name), "utf8")]),
  );
  const broken: string[] = [];
  for (const [name, source] of pages) {
    for (const match of source.matchAll(/href="\/docs\/([\w-]*)\/?(?:#([\w-]+))?"/g)) {
      const target = pages.get(match[1] || "index");
      if (target === undefined || (match[2] && !target.includes(`id="${match[2]}"`))) {
        broken.push(`${name}.astro: ${match[0]}`);
      }
    }
  }
  expect(broken).toEqual([]);
});

test("the CI page quotes the refusal that stack ci prints", async () => {
  const { CI_UNAVAILABLE } = await import("../../cli/src/commands/ci.ts");
  const page = readFileSync(resolve(ROOT, "packages/site/src/pages/docs/ci.astro"), "utf8");
  // A boolean keeps a failure from dumping the whole page.
  expect(page.replaceAll("\\`", "`").includes(CI_UNAVAILABLE)).toBe(true);
});
