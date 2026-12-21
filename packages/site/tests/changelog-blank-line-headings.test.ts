import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { entriesBySection } from "./changelog-markdown";

const fixture = readFileSync(join(import.meta.dir, "__fixtures__/changelog-blank-line-headings.md"), "utf8");

test("blank lines around headings, at file edges and with whitespace-only lines create no extra entries", () => {
  expect(entriesBySection(fixture)).toEqual({
    "0.4.0 (2026-05-10)": [],
    "0.4.0 (2026-05-10) / Added": ["Wrapped entry that\ncontinues on a second line.", "Next entry."],
    "0.4.0 (2026-05-10) / Fixed": ["Only fix."],
    "[0.3.0] — 2026-05-01": ["Old entry."],
  });
});

test("entry count equals the number of bullet markers in the source", () => {
  const entries = Object.values(entriesBySection(fixture)).flat();
  expect(entries).toHaveLength(fixture.split("\n").filter((l) => /^- /.test(l)).length);
});

test("the real CHANGELOG.md parses identically with blank lines widened before headings and bullets", () => {
  const real = readFileSync(join(import.meta.dir, "../src/data/CHANGELOG.md"), "utf8");
  const expected = entriesBySection(real);
  expect(Object.values(expected).flat().length).toBeGreaterThan(1);
  const widened = `\n\n${real.replace(/\n\n(?=#{2,3} |- )/g, "\n \n\t\n\n\n")}\n\n\n`;
  expect(entriesBySection(widened)).toEqual(expected);
});
