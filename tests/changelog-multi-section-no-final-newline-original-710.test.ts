import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseChangelog } from "./changelog-parse.test";
import { malformedHeadings, sectionEntries, versionBodies, versionSections } from "./changelog-parser-utils";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

/** Drops the one empty line a final newline adds to the last body (the shared parsers keep it). */
const withoutFinalBlank = <T extends { body: string }>(rows: T[]): T[] =>
  rows.map((row, i) => (i === rows.length - 1 ? { ...row, body: row.body.replace(/\n\n$/, "\n") } : row));

test("multi-section fixture parses the same with and without a final newline in every parser", () => {
  const withNewline = read("./__fixtures__/changelog-multi-section.md");
  const without = read("./__fixtures__/changelog-multi-section-no-final-newline.md");
  expect(withNewline.endsWith("\n")).toBe(true);
  expect(without.endsWith("\n")).toBe(false);
  // The pair must be equivalent apart from the trailing newline.
  expect(without).toBe(withNewline.replace(/\n$/, ""));

  expect(parseChangelog(without)).toEqual(parseChangelog(withNewline));
  expect(sectionEntries(without)).toEqual(sectionEntries(withNewline));
  expect(malformedHeadings(without)).toEqual(malformedHeadings(withNewline));
  // Body parsers keep the exact source text, so the final newline shows up as
  // exactly one extra empty line at the end of the last body and nowhere else.
  const sections = versionSections(withNewline);
  expect(sections.at(-1)?.body.endsWith("\n\n")).toBe(true);
  expect(versionSections(without)).toEqual(withoutFinalBlank(sections));
  const bodies = [...versionBodies(withNewline)].map(([heading, body]) => ({ heading, body }));
  expect([...versionBodies(without)].map(([heading, body]) => ({ heading, body }))).toEqual(
    withoutFinalBlank(bodies),
  );
  // The last entry survives without the newline.
  expect(parseChangelog(without).at(-1)?.entries.at(-1)).toBe("Older add.");
});
