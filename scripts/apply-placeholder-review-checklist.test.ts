import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { marked } from "marked";

const docUrl = new URL("../docs/apply-placeholder-review-checklist.md", import.meta.url);
const doc = readFileSync(docUrl, "utf8");
const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");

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

function localLinks(markdown: string): string[] {
  const targets: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === "link" && !/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(token.href)) {
      targets.push(token.href);
    }
  });
  return targets;
}

function resolves(target: string): boolean {
  const file = new URL(target, docUrl);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  if (!file.hash) return true;

  // Match the GitHub heading IDs used by the linked Markdown documents.
  const anchors = new Set<string>();
  marked.walkTokens(marked.lexer(readFileSync(file, "utf8")), (token) => {
    if (token.type !== "heading") return;
    const slug = token.text.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/ /g, "-");
    anchors.add(slug);
  });
  return anchors.has(decodeURIComponent(file.hash.slice(1)));
}

test("local documentation links and heading anchors resolve offline", () => {
  const targets = localLinks(doc);
  expect(targets.length).toBeGreaterThan(0);
  for (const target of targets) expect(resolves(target), `Broken link: ${target}`).toBe(true);
});

test("the offline link check reports missing files and heading anchors", () => {
  const missingTarget = "./missing-review-checklist-fixture.md#example";
  const missingAnchor = "../CHANGELOG.md#missing-review-checklist-heading";
  const fixture = [
    "[Sibling file](apply-troubleshooting.md)",
    "[Parent file][release]",
    "[Same-page link](#review-existing-placeholders-after-stack-apply)",
    "[External link](https://example.invalid/missing.md)",
    "`[Code example](missing.md)`",
    `[Missing file](${missingTarget})`,
    `[Missing heading](${missingAnchor})`,
    "",
    "[release]: ../CHANGELOG.md?view=source#unreleased",
  ].join("\n");

  const targets = localLinks(fixture);
  expect(targets).toEqual([
    "apply-troubleshooting.md",
    "../CHANGELOG.md?view=source#unreleased",
    "#review-existing-placeholders-after-stack-apply",
    missingTarget,
    missingAnchor,
  ]);
  expect(targets.filter((target) => !resolves(target))).toEqual([missingTarget, missingAnchor]);
});

test("the review gives operators and agents commands for inventory, repair and verification", () => {
  expect(doc).toContain("`phantom list --json`");
  expect(doc).toContain("`phantom add <NAME> --stdin`");
  expect(doc).toContain("`stack doctor --json`");
});
