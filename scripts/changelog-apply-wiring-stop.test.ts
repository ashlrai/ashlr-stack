import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const changelog = readFileSync(join(import.meta.dir, "..", "CHANGELOG.md"), "utf8");

const RELEASE = "## 0.2.1 (2026-10-16)";
const HEADLINE = "`stack apply` stops attempting to write placeholder secrets";
const CURRENT_BEHAVIOR = "The wiring step never writes to the vault or fills in missing values.";
const CURRENT_GUIDANCE = "run `phantom add <NAME>` from a trusted terminal and enter the real value.";
const HISTORICAL_MARKER = "Previously, wiring ran ";
const HISTORICAL_COMMAND = "`phantom add <KEY> TODO_STACK_APPLY --rotate`";
const HISTORICAL_SUMMARY = "for every declared secret.";

// The historical apply entry, as one list item inside the 0.2.1 release.
// Continuation lines (anything not starting a new item or heading) belong to
// the item above them; the entry must exist exactly once or the guard fails.
function applyStopEntry(text: string): string | undefined {
  const release = text.split(`${RELEASE}\n`)[1]?.split("\n## ")[0];
  const items = release?.match(/^- [^\n]*(?:\n(?!- |#)[^\n]*)*/gm) ?? [];
  const matches = items.filter((item) => item.includes(HEADLINE));
  return matches.length === 1 ? matches[0] : undefined;
}

function entryHasCurrentAndHistoricalDistinction(text: string): boolean {
  const entry = applyStopEntry(text)?.replace(/\s+/g, " ");
  if (entry === undefined) {
    return false;
  }

  const parts = entry.split(HISTORICAL_MARKER);
  if (parts.length !== 2) {
    return false;
  }

  const [current, historical] = parts;
  return (
    current.includes(CURRENT_BEHAVIOR) &&
    current.includes(CURRENT_GUIDANCE) &&
    !current.includes("TODO_STACK_APPLY") &&
    historical.startsWith(HISTORICAL_COMMAND) &&
    historical.includes(HISTORICAL_SUMMARY)
  );
}

// True only when the apply entry itself states the wiring step stopped writing
// placeholder secrets. The headline alone, or the same claim written under a
// different entry, does not count.
function statesWiringStopped(text: string): boolean {
  const entry = applyStopEntry(text);
  return entry !== undefined && entry.replace(/\s+/g, " ").includes(CURRENT_BEHAVIOR);
}

test("the historical stack apply entry states the wiring step stopped writing placeholder secrets", () => {
  const entry = applyStopEntry(changelog);
  expect(entry).toBeDefined();
  expect(entry).toContain(CURRENT_BEHAVIOR);
  expect(entry).toContain(`${HISTORICAL_MARKER}${HISTORICAL_COMMAND}`);
});

test("the relevant changelog entry keeps the current guidance and historical command together", () => {
  const entry = applyStopEntry(changelog);
  expect(entry).toBeDefined();
  expect(entryHasCurrentAndHistoricalDistinction(changelog)).toBe(true);
});

test("current wiring guidance stays separate from the historical command", () => {
  const entry = applyStopEntry(changelog);
  expect(entry).toBeDefined();
  const [current, historical, ...extra] = entry!.replace(/\s+/g, " ").split(HISTORICAL_MARKER);
  expect(extra).toHaveLength(0);
  expect(current).toContain(CURRENT_BEHAVIOR);
  expect(current).toContain(CURRENT_GUIDANCE);
  expect(current).not.toContain("TODO_STACK_APPLY");
  expect(historical).toStartWith(HISTORICAL_COMMAND);
  expect(historical).toContain(HISTORICAL_SUMMARY);
});

test("the original 0.1.0 stack apply entry records the same stop", () => {
  const release = changelog.split("## 0.1.0 — 2026-04-19 (superseded by 0.1.1)\n")[1]?.split("\n## ")[0];
  const entries = release?.split("\n").filter((line) => line.startsWith("- **`stack apply [recipe-id]`**")) ?? [];
  expect(entries).toHaveLength(1);
  expect(entries[0]).toContain(
    "Wiring no longer attempts to write placeholder values; it does not write to the vault or fill in missing values.",
  );
});

test("the guard fails when the wiring claim leaves the entry", () => {
  const entry = applyStopEntry(changelog);
  expect(entry).toBeDefined();

  // Claim deleted outright.
  expect(statesWiringStopped(changelog.replace(CURRENT_BEHAVIOR, ""))).toBe(false);

  // Claim inverted.
  expect(
    statesWiringStopped(changelog.replace(CURRENT_BEHAVIOR, "The wiring step writes placeholders to the vault.")),
  ).toBe(false);

  // Claim moved to a different entry in the same release: the apply entry no
  // longer states it.
  const neighbor = "- **`stack apply` with a missing recipe writes nothing.**";
  const moved = changelog
    .replace(entry!, entry!.replace(CURRENT_BEHAVIOR, ""))
    .replace(neighbor, `- ${CURRENT_BEHAVIOR}\n${neighbor}`);
  expect(statesWiringStopped(moved)).toBe(false);
});

test("the combined-entry guard fails when the current guidance or historical command leaves the entry", () => {
  const entry = applyStopEntry(changelog);
  expect(entry).toBeDefined();
  const neighbor = "- **`stack apply` with a missing recipe writes nothing.**";

  expect(entryHasCurrentAndHistoricalDistinction(changelog.replace(CURRENT_GUIDANCE, ""))).toBe(false);
  expect(entryHasCurrentAndHistoricalDistinction(changelog.replace(HISTORICAL_COMMAND, "`phantom add <KEY>`"))).toBe(false);

  const movedCurrent = changelog
    .replace(entry!, entry!.replace(CURRENT_GUIDANCE, ""))
    .replace(neighbor, `${neighbor}\n  Then ${CURRENT_GUIDANCE}`);
  expect(entryHasCurrentAndHistoricalDistinction(movedCurrent)).toBe(false);

  const historicalSentence =
    `${HISTORICAL_MARKER}${HISTORICAL_COMMAND} (then without \`--rotate\`) ${HISTORICAL_SUMMARY}`;
  const movedHistorical = changelog
    .replace(entry!, entry!.replace(historicalSentence, ""))
    .replace(neighbor, `${neighbor}\n  ${historicalSentence}`);
  expect(entryHasCurrentAndHistoricalDistinction(movedHistorical)).toBe(false);
});

test("the guard fails when the entry is dropped or duplicated", () => {
  const entry = applyStopEntry(changelog);
  expect(entry).toBeDefined();
  expect(statesWiringStopped(changelog.replace(entry!, ""))).toBe(false);
  expect(statesWiringStopped(changelog.replace(entry!, `${entry}\n${entry}`))).toBe(false);
  expect(entryHasCurrentAndHistoricalDistinction(changelog.replace(entry!, ""))).toBe(false);
  expect(entryHasCurrentAndHistoricalDistinction(changelog.replace(entry!, `${entry}\n${entry}`))).toBe(false);
});

test("wrapping the entry across lines does not fool either guard", () => {
  const entry = applyStopEntry(changelog);
  expect(entry).toBeDefined();
  const wrapped = changelog.replace(
    entry!,
    entry!
      .replace(CURRENT_BEHAVIOR, "The wiring step\n  never writes to the vault or\n  fills in missing values.")
      .replace(`${HISTORICAL_MARKER}${HISTORICAL_COMMAND}`, `Previously, wiring ran\n  ${HISTORICAL_COMMAND}`),
  );
  expect(statesWiringStopped(wrapped)).toBe(true);
  expect(entryHasCurrentAndHistoricalDistinction(wrapped)).toBe(true);
});
