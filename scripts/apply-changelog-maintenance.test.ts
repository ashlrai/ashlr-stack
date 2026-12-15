import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const guidePath = resolve(import.meta.dir, "../docs/apply-changelog-maintenance.md");
const guide = readFileSync(guidePath, "utf8");

test("maintenance guide links to existing relative Markdown files", () => {
  const links = [...guide.matchAll(/\]\(([^)]+\.md)(?:#[^)]*)?\)/g)].map((match) => match[1]);
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) {
    expect(existsSync(resolve(dirname(guidePath), link)), link).toBe(true);
  }
});

test("the maintenance link reaches the existing instructions", () => {
  const readerGuide = readFileSync(resolve(dirname(guidePath), "apply-changelog-reader-guide.md"), "utf8");
  expect(guide).toContain("apply-changelog-reader-guide.md#maintaining-these-notes");
  expect(readerGuide).toContain("## Maintaining these notes");
});

test("maintenance guide includes the apply search terms", () => {
  const searchTerms = guide.match(/^Search terms: (.+)$/m)?.[1];
  expect(searchTerms).toContain("`stack apply`");
  expect(searchTerms).toContain("`TODO_STACK_APPLY`");
});

test("the historical apply entry remains marked as superseded by its replacement", () => {
  for (const path of ["../CHANGELOG.md", "../packages/site/src/data/CHANGELOG.md"]) {
    const changelog = readFileSync(resolve(import.meta.dir, path), "utf8");
    const releases = changelog.split(/(?=^## )/m);
    const historical = releases.filter((release) => /^## 0\.1\.0\b/m.test(release));
    const replacement = releases.filter((release) => /^## 0\.1\.1\b/m.test(release));

    expect(historical, path).toHaveLength(1);
    expect(replacement, path).toHaveLength(1);
    expect(historical[0].split("\n")[0], path).toBe("## 0.1.0 — 2026-04-19 (superseded by 0.1.1)");
    expect(historical[0], path).toContain("- **`stack apply [recipe-id]`**");
    expect(replacement[0].split("\n")[0], path).toBe("## 0.1.1 — 2026-04-19");
  }
});

// CHANGELOG.md lists releases newest first, so the superseded 0.1.0 entry (the
// earlier release) must sit directly below its 0.1.1 correction. Returns a
// problem description, or null when the order is right.
function supersededOrderProblem(changelog: string): string | null {
  const headings = [...changelog.matchAll(/^## (?:\[)?(\d+\.\d+\.\d+)\b/gm)].map((m) => m[1]);
  const old = headings.indexOf("0.1.0");
  const fix = headings.indexOf("0.1.1");
  if (old === -1) return "missing 0.1.0 entry";
  if (fix === -1) return "missing 0.1.1 entry";
  if (headings.indexOf("0.1.0", old + 1) !== -1 || headings.indexOf("0.1.1", fix + 1) !== -1) {
    return "duplicate 0.1.0 or 0.1.1 entry";
  }
  if (old < fix) return "0.1.0 is listed above its 0.1.1 correction";
  if (old !== fix + 1) return "0.1.0 and 0.1.1 are not adjacent";
  return null;
}

test("the superseded 0.1.0 entry sits with its 0.1.1 correction in both changelogs", () => {
  for (const path of ["../CHANGELOG.md", "../packages/site/src/data/CHANGELOG.md"]) {
    const changelog = readFileSync(resolve(import.meta.dir, path), "utf8");
    expect(supersededOrderProblem(changelog), path).toBeNull();
  }
});

test("the order check detects reversed, missing and duplicate entries", () => {
  const e = (v: string) => `## ${v} — 2026-04-19\n\n- x\n\n`;
  expect(supersededOrderProblem(e("0.1.1") + e("0.1.0"))).toBeNull();
  expect(supersededOrderProblem(e("0.2.0") + e("0.1.1") + e("0.1.0"))).toBeNull();
  expect(supersededOrderProblem(e("0.1.0") + e("0.1.1"))).toContain("above");
  expect(supersededOrderProblem(e("0.1.1"))).toContain("missing 0.1.0");
  expect(supersededOrderProblem(e("0.1.0"))).toContain("missing 0.1.1");
  expect(supersededOrderProblem(e("0.1.1") + e("0.1.1") + e("0.1.0"))).toContain("duplicate");
  expect(supersededOrderProblem(e("0.1.1") + e("0.1.5") + e("0.1.0"))).toContain("adjacent");
});
