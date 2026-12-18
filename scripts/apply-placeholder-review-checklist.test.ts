import { expect, test } from "bun:test";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { extractMarkdownLinks, resolveDocLink, stripMarkdownCode } from "./repo-hygiene.ts";

const root = resolve(import.meta.dir, "..");
const repoRoot = realpathSync(root);
const docPath = "docs/apply-placeholder-review-checklist.md";
const doc = readFileSync(resolve(root, docPath), "utf8");
const changelog = readFileSync(resolve(root, "CHANGELOG.md"), "utf8");

test("historical placeholder attempts failed without establishing vault contents", () => {
  const introduction = doc.split(/\n\s*\n/)[1].replace(/\s+/g, " ");
  expect(introduction).toMatch(/old wiring attempted to add `TODO_STACK_APPLY`, but every attempt failed/);
  expect(introduction).toContain("zero `envelopes` count does not prove what is in the vault");
});

test("directs readers to review affected secret wiring and webhook stubs", () => {
  const normalized = doc.replace(/\s+/g, " ");
  expect(normalized).toContain("Use the saved recipe and prior apply output to list the required secret names and provider outcomes");
  expect(normalized).toContain("Review the affected wiring for those names and providers");
  expect(normalized).toContain("checks the whole recipe, including failed providers");
  expect(normalized).toContain("Review webhook stubs if applicable");
  expect(normalized).toContain("they need signature verification before use");
});

test("name classification lists both present and missing outcomes", () => {
  const classification = doc.match(
    /^- \[ \] \*\*Classify each required name\.\*\*.*(?:\n {2}.*)*/m,
  )?.[0];
  expect(classification).toBeDefined();
  expect(classification).toMatch(/\bpresent\b/);
  expect(classification).toMatch(/\bmissing\b/);
});

test("review guidance reflects the historical failure and current name checks", () => {
  expect(changelog).toContain("every call failed");
  expect(changelog).toContain("a missing name does not itself fail apply");
  for (const text of [
    "every attempt failed",
    "checks\nnames without filling values",
    "including failed\n  providers",
    "Missing names alone do not fail apply; provider failures do",
    "`--noWire`",
    "Unknown providers are also skipped",
    "present but\n  unverified, confirmed placeholder, or verified usable",
    "`not in Phantom` means missing",
  ]) expect(doc).toContain(text);
});

test("review and replacement protect values and avoid treating presence as proof", () => {
  for (const text of [
    "do not record or share values",
    "A present name is\n  not evidence of a valid credential",
    "do not assume a value is a placeholder",
    "`phantom remove <NAME>`",
    "`phantom add <NAME>`",
    "Removal leaves the name unavailable until it is re-added",
    "do not remove an\n  unverified or working credential",
    "verify provider access and application behavior without exposing the value",
    "Do not rerun apply just to inspect the vault",
  ]) expect(doc).toContain(text);
  expect(doc).not.toMatch(/phantom add[^\n`]*TODO_STACK_APPLY/);
});

function resolvesInsideRepo(target: string): boolean {
  const file = resolveDocLink(docPath, target);
  if (file === null) return true;
  const absolute = resolve(root, file);
  if (!statSync(absolute, { throwIfNoEntry: false })?.isFile()) return false;
  const rooted = relative(repoRoot, realpathSync(absolute));
  return !isAbsolute(rooted) && rooted !== ".." && !rooted.startsWith(`..${sep}`);
}

function brokenRepoTargets(markdown: string): string[] {
  return extractMarkdownLinks(stripMarkdownCode(markdown)).filter((target) => !resolvesInsideRepo(target));
}

test("relative markdown links resolve to files inside the repository", () => {
  expect(brokenRepoTargets(doc)).toEqual([]);
});

test("the offline link check resolves relative markdown files against the repo", () => {
  const target = "../CHANGELOG.md#unreleased";
  const fixture = [
    "[Sibling file](apply-troubleshooting.md)",
    `[Parent file](${target})`,
    "[Same-page link](#example)",
    "[External link](https://example.invalid/missing.md)",
    "`[Code link](missing-review-checklist-fixture.md)`",
  ].join("\n");

  expect(brokenRepoTargets(fixture)).toEqual([]);
  expect(resolvesInsideRepo(target)).toBe(true);
});

test("the offline link check reports missing files, directory links, and targets outside the repo", () => {
  expect(resolvesInsideRepo("./missing-review-checklist-fixture.md#example")).toBe(false);
  expect(resolvesInsideRepo("../docs/")).toBe(false);
  expect(resolvesInsideRepo("../../../../../../tmp/review-checklist.md")).toBe(false);
});
