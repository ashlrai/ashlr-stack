import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = join(import.meta.dir, "..");
const docPath = join(root, "docs/apply-wiring-history.md");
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

test("relative references and changelog headings exist", () => {
  const headings = [...changelog.matchAll(/^#+ (.+)$/gm)].map((match) =>
    match[1].toLowerCase().replace(/[^\w\s-]/g, "").replace(/ /g, "-"),
  );
  for (const match of doc.matchAll(/\]\(([^)\s]+)\)/g)) {
    const [target, fragment] = match[1].split("#");
    const path = resolve(dirname(docPath), target);
    expect(existsSync(path), `broken link: ${match[1]}`).toBe(true);
    if (fragment && path === join(root, "CHANGELOG.md")) {
      expect(headings).toContain(fragment);
    }
  }
});
