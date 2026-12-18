import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const releaseHeading = "## 0.1.0 — 2026-04-19 (superseded by 0.1.1)\n";
const entryStart = "- **`stack apply [recipe-id]`**";
const historicalDescription =
  "Historically, wiring attempted to write a `TODO_STACK_APPLY` placeholder for each declared secret, " +
  "but those calls failed; the 0.2.1 fix above removed the attempts.";

function originalApplyRelease(changelog: string): string {
  const release = changelog.split(releaseHeading)[1]?.split("\n## ")[0];
  expect(release).toBeDefined();
  return release!;
}

function originalApplyEntry(release: string): string {
  const entries = release.split("\n").filter((line) => line.startsWith(entryStart));
  expect(entries).toHaveLength(1);
  return entries[0];
}

test("the original stack apply entry describes the end of placeholder writes", () => {
  const changelog = readFileSync(join(import.meta.dir, "..", "CHANGELOG.md"), "utf8");
  const entry = originalApplyEntry(originalApplyRelease(changelog));
  expect(entry).toContain("Historically, wiring attempted to write a `TODO_STACK_APPLY` placeholder");
  expect(entry).toContain("those calls failed; the 0.2.1 fix above removed the attempts");
  const currentPlaceholderWrite = /\b(?:wiring|`stack apply`|it) (?:now |still )?(?:writes|creates|stores|adds) (?:a |the )?placeholder/i;
  expect(entry).not.toMatch(currentPlaceholderWrite);
  expect(`${entry} Wiring now writes a placeholder.`).toMatch(currentPlaceholderWrite);
  expect(entry).toContain(
    "Wiring no longer attempts to write placeholder values; it does not write to the vault or fill in missing values.",
  );
  expect(entry).toContain("Provider setup may already store real values");
  expect(entry).toContain("run `phantom add <NAME>` from a trusted terminal and enter the real value");
});

function expectHistoricalDescriptionScope(changelog: string): void {
  const release = originalApplyRelease(changelog);
  const entry = originalApplyEntry(release);

  expect(entry).toContain(historicalDescription);
  expect(changelog.split("\n").filter((line) => line.includes(historicalDescription))).toEqual([entry]);
  expect(release.split("\n").filter((line) => line.includes("TODO_STACK_APPLY"))).toEqual([entry]);
}

test.each(["CHANGELOG.md", "packages/site/src/data/CHANGELOG.md"])(
  "the historical placeholder description is scoped to the original apply entry in %s",
  (path) => {
    const changelog = readFileSync(join(import.meta.dir, "..", path), "utf8");
    expectHistoricalDescriptionScope(changelog);
  },
);

test.each([
  "- **`stack recommend [query]`**",
  "- **`stack apply` stops attempting to write placeholder secrets.**",
])("the scope check rejects moving the historical description to %s", (destinationStart) => {
  const changelog = readFileSync(join(import.meta.dir, "..", "CHANGELOG.md"), "utf8");
  expectHistoricalDescriptionScope(changelog);

  const entry = originalApplyEntry(originalApplyRelease(changelog));
  const destinations = changelog.split("\n").filter((line) => line.startsWith(destinationStart));
  expect(destinations).toHaveLength(1);
  const destination = `${destinations[0]} ${historicalDescription}`;
  const moved = changelog
    .replace(entry, entry.replace(` ${historicalDescription}`, ""))
    .replace(destinations[0], destination);

  // The complete description is still present, but under a different entry.
  expect(moved.split("\n").filter((line) => line.includes(historicalDescription))).toEqual([destination]);
  expect(() => expectHistoricalDescriptionScope(moved)).toThrow();
});
