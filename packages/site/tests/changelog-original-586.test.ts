import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { marked } from "marked";
import { duplicateVersions, historicalApplyReleases } from "./changelog-markdown";

const root = join(import.meta.dir, "../../..");

test("empty fixture returns no tokens without throwing", () => {
  const fixture = readFileSync(join(import.meta.dir, "__fixtures__/changelog-original-586-empty.md"), "utf8");
  expect(fixture).toBe("");
  const tokens = marked.lexer(fixture);
  expect(tokens).toEqual([]);
});

test("empty fixture returns no entries for all changelog parsers", () => {
  const fixture = readFileSync(join(import.meta.dir, "__fixtures__/changelog-original-586-empty.md"), "utf8");

  // Lexer produces no tokens, so downstream parsers return empty arrays.
  expect(historicalApplyReleases(fixture)).toEqual([]);
  expect(duplicateVersions(fixture)).toEqual([]);
});

test("empty string input also returns no entries without throwing", () => {
  expect(marked.lexer("")).toEqual([]);
  expect(historicalApplyReleases("")).toEqual([]);
  expect(duplicateVersions("")).toEqual([]);
});

test("published changelog parser does not throw on the live file", () => {
  const published = readFileSync(join(root, "packages/site/src/data/CHANGELOG.md"), "utf8");
  expect(() => marked.lexer(published)).not.toThrow();
  expect(() => historicalApplyReleases(published)).not.toThrow();
  expect(() => duplicateVersions(published)).not.toThrow();
});
