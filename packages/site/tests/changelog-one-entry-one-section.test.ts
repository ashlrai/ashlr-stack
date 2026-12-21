import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSections } from "./changelog-markdown";

const root = join(import.meta.dir, "../../..");
const fixture = readFileSync(join(import.meta.dir, "__fixtures__/changelog-one-entry-one-section.md"), "utf8");

test("parser returns the single section and its entry once", () => {
  expect(parseSections(fixture)).toEqual([
    { heading: "Added", entries: ["Single entry in the only section."] },
  ]);
});

test("the entry is counted exactly once with no duplicates", () => {
  const [section] = parseSections(fixture);
  expect(section).not.toBeNull();
  expect(section!.entries).toHaveLength(1);
  expect(section!.entries.filter((e) => e === section!.entries[0])).toHaveLength(1);
});

test("published changelog section entries are unique within their sections", () => {
  const published = readFileSync(join(root, "packages/site/src/data/CHANGELOG.md"), "utf8");
  const sections = parseSections(published);
  expect(sections.length).toBeGreaterThan(0);
  for (const section of sections) {
    for (const entry of section.entries) {
      expect(section.entries.filter((e) => e === entry), `duplicate in ${section.heading}`).toHaveLength(1);
    }
  }
});
