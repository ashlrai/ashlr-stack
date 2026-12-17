import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

/** Extract the first dated version heading (after `## Unreleased`) from a changelog. */
function latestVersionHeading(markdown: string): string {
  const HEADING = /^## (?!\s*$)/;
  for (const line of markdown.split("\n")) {
    if (HEADING.test(line)) {
      // Skip "## Unreleased" — we want the latest released version.
      if (!line.startsWith("## Unreleased")) {
        return line;
      }
    }
  }
  return "";
}

type ChangelogDifference = {
  byteOffset: number;
  line: number;
  rootLine: string;
  siteLine: string;
};

function lineNumberAt(buffer: Buffer, byteOffset: number): number {
  let line = 1;
  for (let index = 0; index < Math.min(byteOffset, buffer.length); index += 1) {
    if (buffer[index] === 0x0a) line += 1;
  }
  return line;
}

function lineAt(buffer: Buffer, byteOffset: number): string {
  if (byteOffset >= buffer.length) return "<end of file>";

  let start = byteOffset;
  while (start > 0 && buffer[start - 1] !== 0x0a) start -= 1;

  let end = byteOffset;
  while (end < buffer.length && buffer[end] !== 0x0a && buffer[end] !== 0x0d) end += 1;

  return buffer.subarray(start, end).toString("utf8");
}

function firstByteDifference(rootBytes: Buffer, siteBytes: Buffer): ChangelogDifference | null {
  const sharedLength = Math.min(rootBytes.length, siteBytes.length);
  let byteOffset = 0;
  while (byteOffset < sharedLength && rootBytes[byteOffset] === siteBytes[byteOffset]) {
    byteOffset += 1;
  }

  if (byteOffset === sharedLength && rootBytes.length === siteBytes.length) return null;

  return {
    byteOffset,
    line: lineNumberAt(rootBytes, byteOffset),
    rootLine: lineAt(rootBytes, byteOffset),
    siteLine: lineAt(siteBytes, byteOffset),
  };
}

test("CHANGELOG.md and site CHANGELOG.md share the same latest version heading", () => {
  const source = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  const site = readFileSync(join(root, "packages/site/src/data/CHANGELOG.md"), "utf8");

  const sourceHeading = latestVersionHeading(source);
  const siteHeading = latestVersionHeading(site);

  expect(sourceHeading).not.toBe("");
  expect(siteHeading).not.toBe("");
  expect(sourceHeading).toBe(siteHeading);
});

test("byte-identical changelogs pass the comparison", () => {
  const bytes = Buffer.from("## Unreleased\n\n- Same entry\n", "utf8");
  expect(firstByteDifference(bytes, Buffer.from(bytes))).toBeNull();
});

test("a content mismatch is reported with its first differing line", () => {
  const difference = firstByteDifference(Buffer.from("same\nroot\n"), Buffer.from("same\nsite\n"));
  expect(difference).toEqual({ byteOffset: 5, line: 2, rootLine: "root", siteLine: "site" });
});

test("a length-only mismatch is reported at the end of the shorter file", () => {
  const difference = firstByteDifference(Buffer.from("one\n"), Buffer.from("one\ntwo\n"));
  expect(difference).toEqual({
    byteOffset: 4,
    line: 2,
    rootLine: "<end of file>",
    siteLine: "two",
  });
});

test("CHANGELOG.md is mirrored byte-for-byte in packages/site/src/data/CHANGELOG.md", () => {
  const source = readFileSync(join(root, "CHANGELOG.md"));
  const site = readFileSync(join(root, "packages/site/src/data/CHANGELOG.md"));
  const difference = firstByteDifference(source, site);

  if (difference) {
    throw new Error(
      `Changelog mirror mismatch at byte ${difference.byteOffset} (line ${difference.line}):\n` +
        `root: ${difference.rootLine}\n` +
        `site: ${difference.siteLine}`,
    );
  }

  expect(difference).toBeNull();
});
