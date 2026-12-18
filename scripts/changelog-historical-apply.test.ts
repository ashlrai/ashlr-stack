import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const paths = ["CHANGELOG.md", "packages/site/src/data/CHANGELOG.md"] as const;
const releaseHeading = "## 0.1.0 — 2026-04-19 (superseded by 0.1.1)\n";
const entryStart = "- **`stack apply [recipe-id]`**";
const historicalDescription = "Historically, wiring attempted to write a `TODO_STACK_APPLY` placeholder";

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

function hasScopedHistoricalDescription(changelog: string): boolean {
  const release = changelog.split(releaseHeading)[1]?.split("\n## ")[0];
  if (!release) return false;
  const entries = release.split("\n").filter((line) => line.startsWith(entryStart));
  if (entries.length !== 1) return false;
  const entry = entries[0];
  if (entry.split(historicalDescription).length - 1 !== 1) return false;
  return release.split("\n").filter((line) => line.includes(historicalDescription)).length === 1;
}

test.each(paths)("%s keeps the original stack apply entry as a historical note", (path) => {
  const changelog = readFileSync(join(import.meta.dir, "..", path), "utf8");
  const entry = originalApplyEntry(originalApplyRelease(changelog));
  expect(entry).toContain(historicalDescription);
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

test.each(paths)("%s scopes the historical placeholder description to the original apply entry", (path) => {
  const changelog = readFileSync(join(import.meta.dir, "..", path), "utf8");
  const release = originalApplyRelease(changelog);
  const entry = originalApplyEntry(release);

  expect(entry.split(historicalDescription).length - 1).toBe(1);
  expect(release.split("\n").filter((line) => line.includes(historicalDescription))).toEqual([entry]);
  expect(hasScopedHistoricalDescription(changelog)).toBe(true);

  const releaseWithoutDescription = release.replace(historicalDescription, "The old placeholder description is omitted");
  expect(hasScopedHistoricalDescription(changelog.replace(release, releaseWithoutDescription))).toBe(false);

  const nearbyEntry = "- A nearby note now repeats the historical placeholder description.";
  const movedToNearbyEntry = changelog.replace(
    release,
    `${releaseWithoutDescription}\n${nearbyEntry} ${historicalDescription}`,
  );
  expect(hasScopedHistoricalDescription(movedToNearbyEntry)).toBe(false);

  const duplicatedElsewhere = changelog.replace(entry, `${entry}\n${nearbyEntry} ${historicalDescription}`);
  expect(hasScopedHistoricalDescription(duplicatedElsewhere)).toBe(false);

  const duplicatedWithinEntry = changelog.replace(entry, `${entry} ${historicalDescription}`);
  expect(hasScopedHistoricalDescription(duplicatedWithinEntry)).toBe(false);
});
