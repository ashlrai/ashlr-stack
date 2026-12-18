import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const copies = ["CHANGELOG.md", "packages/site/src/data/CHANGELOG.md"] as const;

// Newest first, these three bullets tell the apply-placeholder story in order:
// the current read-only behavior, the release that removed placeholder writes,
// then the superseded original feature entry.
const ENTRY_ORDER = [
  {
    label: "current apply behavior",
    prefix: "- `stack apply` does not create placeholder secrets.",
  },
  {
    label: "0.2.1 placeholder-write removal",
    prefix: "- **`stack apply` stops attempting to write placeholder secrets.**",
  },
  {
    label: "superseded 0.1.0 apply",
    prefix: "- **`stack apply [recipe-id]`**",
  },
] as const;

function positionsOf(lines: string[], prefix: string): number[] {
  const positions: number[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.startsWith(prefix)) positions.push(index);
  }
  return positions;
}

// Returns a problem description, or null when each apply entry is unique and
// the newest-first changelog order puts the current entry before the
// superseded original.
function applyEntryOrderProblem(changelog: string): string | null {
  const lines = changelog.split("\n");
  const positions: number[] = [];
  for (const { label, prefix } of ENTRY_ORDER) {
    const matches = positionsOf(lines, prefix);
    if (matches.length === 0) return `missing ${label} entry`;
    if (matches.length > 1) return `duplicate ${label} entry`;
    positions.push(matches[0]);
  }
  for (const [index, position] of positions.entries()) {
    const next = positions[index + 1];
    if (next === undefined) break;
    if (position >= next) {
      const current = ENTRY_ORDER[index].label;
      const nextEntry = ENTRY_ORDER[index + 1].label;
      return `${current} entry does not precede the ${nextEntry} entry`;
    }
  }
  return null;
}

function fixture(entries: readonly string[]): string {
  return entries.join("\n");
}

function swapEntryLines(changelog: string, first: string, second: string): string {
  const lines = changelog.split("\n");
  const firstLine = lines.find((line) => line.startsWith(first));
  const secondLine = lines.find((line) => line.startsWith(second));
  if (!firstLine || !secondLine) {
    throw new Error("both entries must exist before they can be swapped");
  }
  return lines
    .map((line) => {
      if (line === firstLine) return secondLine;
      if (line === secondLine) return firstLine;
      return line;
    })
    .join("\n");
}

test("the current stack apply entry precedes the superseded entry in both changelogs", () => {
  for (const path of copies) {
    const changelog = readFileSync(join(root, path), "utf8");
    expect(applyEntryOrderProblem(changelog), path).toBeNull();
  }
});

test("the order check rejects the real changelog with those entries reversed", () => {
  const [current, , superseded] = ENTRY_ORDER.map((entry) => entry.prefix);
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  const reversed = swapEntryLines(changelog, current, superseded);
  expect(applyEntryOrderProblem(changelog)).toBeNull();
  expect(applyEntryOrderProblem(reversed)).toContain(
    "current apply behavior entry does not precede",
  );
});

test("the order check fails when the current and superseded entries are reversed", () => {
  const [current, removal, superseded] = ENTRY_ORDER.map((entry) => entry.prefix);
  expect(applyEntryOrderProblem(fixture([current, removal, superseded]))).toBeNull();
  expect(applyEntryOrderProblem(fixture([superseded, removal, current]))).toContain(
    "current apply behavior entry does not precede",
  );
  expect(applyEntryOrderProblem(fixture([removal, superseded, current]))).toContain(
    "current apply behavior entry does not precede",
  );
});

test("the order check detects missing and duplicate entries", () => {
  const [current, removal, superseded] = ENTRY_ORDER.map((entry) => entry.prefix);
  expect(applyEntryOrderProblem(fixture([removal, superseded]))).toBe(
    "missing current apply behavior entry",
  );
  expect(applyEntryOrderProblem(fixture([current, superseded]))).toBe(
    "missing 0.2.1 placeholder-write removal entry",
  );
  expect(applyEntryOrderProblem(fixture([current, removal]))).toBe(
    "missing superseded 0.1.0 apply entry",
  );
  expect(applyEntryOrderProblem(fixture([current, current, removal, superseded]))).toBe(
    "duplicate current apply behavior entry",
  );
  expect(applyEntryOrderProblem(fixture([current, removal, removal, superseded]))).toBe(
    "duplicate 0.2.1 placeholder-write removal entry",
  );
  expect(applyEntryOrderProblem(fixture([current, removal, superseded, superseded]))).toBe(
    "duplicate superseded 0.1.0 apply entry",
  );
});
