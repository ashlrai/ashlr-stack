import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Token } from "marked";
import { latestReleaseFromChangelog } from "../scripts/gen-site-facts";
import { parseVersions } from "./changelog-markdown";

/** All list-item texts across every list in a version body. */
function allListItems(body: Token[]): string[] {
  const items: string[] = [];
  for (const t of body) {
    if (t.type === "list") {
      const list = t as { items: { text: string }[] };
      items.push(...list.items.map((i) => i.text));
    }
  }
  return items;
}

const published = readFileSync(join(import.meta.dir, "../src/data/CHANGELOG.md"), "utf8");
const fixture = published.replace(/\n+$/, "");

test("fixture really ends without a trailing newline", () => {
  expect(fixture.endsWith("\n")).toBe(false);
  // Final line is the last bullet entry — no newline after the period.
  expect(fixture.endsWith("fake-phantom integration harness.")).toBe(true);
});

test("final version entry is fully parsed when the input ends immediately after its text", () => {
  const versions = parseVersions(fixture);
  const last = versions[versions.length - 1];
  expect(last.heading).toBe("0.1.0 — 2026-04-19 (superseded by 0.1.1)");

  // The final entry must appear among all list items in the version.
  const items = allListItems(last.body);
  expect(items.at(-1)).toBe(
    "47 tests across 12 files; fetch-mocked provider tests and fake-phantom integration harness.",
  );
  // The `raw` body text ends right at the final entry — no truncation.
  expect(last.raw.endsWith("- 47 tests across 12 files; fetch-mocked provider tests and fake-phantom integration harness.")).toBe(true);
});

test("fixture has the same version headings as the published changelog", () => {
  const fixtureVersions = parseVersions(fixture);
  const publishedVersions = parseVersions(published);
  expect(fixtureVersions.map((v) => v.heading)).toEqual(publishedVersions.map((v) => v.heading));
});

test("version bodies match the published changelog with or without its trailing newline", () => {
  const fixtureVersions = parseVersions(fixture);
  const publishedVersions = parseVersions(published);
  expect(fixtureVersions.map((v) => v.heading)).toEqual(publishedVersions.map((v) => v.heading));
  expect(fixtureVersions.map((v) => v.raw.trimEnd())).toEqual(publishedVersions.map((v) => v.raw.trimEnd()));
});

test("site-facts release lookup still finds the latest release", () => {
  const root = join(import.meta.dir, "../../..");
  const { version } = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8"));
  const source = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  const heading = source.match(/^## (\d+\.\d+\.\d+) \((\d{4}-\d{2}-\d{2})\)$/m);
  expect(heading?.[1]).toBe(version);
  expect(latestReleaseFromChangelog(fixture)).toEqual({ version, date: heading?.[2], scope: "source-changelog" });
});
