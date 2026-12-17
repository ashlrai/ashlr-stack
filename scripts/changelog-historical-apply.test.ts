import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const releaseHeading = "## 0.1.0 — 2026-04-19 (superseded by 0.1.1)\n";
const entryStart = "- **`stack apply [recipe-id]`**";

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

test("the historical placeholder description is scoped to the original apply entry", () => {
  const changelog = readFileSync(join(import.meta.dir, "..", "CHANGELOG.md"), "utf8");
  const release = originalApplyRelease(changelog);
  const entry = originalApplyEntry(release);
  const historicalDescription = "Historically, wiring attempted to write a `TODO_STACK_APPLY` placeholder";

  expect(entry).toContain(historicalDescription);
  expect(release.split("\n").filter((line) => line.includes(historicalDescription))).toEqual([entry]);
  expect(release.split("\n").filter((line) => line.includes("TODO_STACK_APPLY"))).toEqual([entry]);
});
