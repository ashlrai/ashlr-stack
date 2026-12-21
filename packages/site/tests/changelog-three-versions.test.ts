import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseVersions, itemTexts } from "./changelog-markdown";

const root = join(import.meta.dir, "../../..");

test("three-version fixture parses every version in source order with its own body", () => {
  const fixture = readFileSync(join(import.meta.dir, "__fixtures__/changelog-three-versions.md"), "utf8");
  const versions = parseVersions(fixture);
  expect(versions.map((v) => v.heading)).toEqual(["0.3.0 (2026-05-01)", "[0.2.0] — 2026-04-23", "0.1.0 (2026-04-19)"]);
  expect(versions.map((v) => itemTexts(v.body))).toEqual([
    ["Third version entry."],
    ["Second version entry."],
    ["First version entry."],
  ]);
});

test("site changelog yields its released versions in source order, each with a body", () => {
  const published = readFileSync(join(root, "packages/site/src/data/CHANGELOG.md"), "utf8");
  const versions = parseVersions(published);
  expect(versions.length).toBeGreaterThanOrEqual(3);
  // `## Unreleased` is not a version, so the first one is the newest release.
  const { version } = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8"));
  const source = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  const heading = source.match(/^## (\d+\.\d+\.\d+ \(\d{4}-\d{2}-\d{2}\))$/m)?.[1];
  expect(heading?.startsWith(`${version} (`)).toBe(true);
  expect(versions[0].heading).toBe(heading);
  for (const v of versions.slice(0, 3)) expect(itemTexts(v.body).length).toBeGreaterThan(0);
  const headings = versions.map((v) => v.heading);
  expect(new Set(headings).size).toBe(headings.length);
});
