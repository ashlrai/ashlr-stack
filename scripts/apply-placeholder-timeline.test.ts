import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

test("placeholder timeline lists all release entries in chronological order", () => {
  const doc = readFileSync(join(root, "docs/changelog-placeholder-timeline.md"), "utf8");
  const timeline = doc.split(/^## Timeline\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  const entries = [...timeline.matchAll(/^\| `## ([^`]+)` \| ([^|]+) \|/gm)].map(
    ([, release, date]) => [release, date.trim()],
  );

  expect(entries).toEqual([
    ["0.1.0 — 2026-04-19", "2026-04-19"],
    ["0.2.1 (2026-10-16)", "2026-10-16"],
    ["0.2.2 (2026-10-25)", "2026-10-25"],
    ["0.3.0 (2026-10-31)", "2026-10-31"],
    ["Unreleased", "—"],
  ]);
});

for (const path of [
  "docs/changelog-placeholder-timeline.md",
  "CHANGELOG.md",
  "packages/site/src/data/CHANGELOG.md",
]) {
  test(`${path} places the historical retry without --rotate after the first attempt`, () => {
    // Flatten the timeline's wrapped blockquote as well as ordinary prose.
    const text = readFileSync(join(root, path), "utf8").replace(/^> ?/gm, "").replace(/\s+/g, " ");
    const firstAttempt = "Previously, wiring ran `phantom add <KEY> TODO_STACK_APPLY --rotate`";
    const retry = "(then without `--rotate`)";
    const firstAttemptAt = text.indexOf(firstAttempt);
    const retryAt = text.indexOf(retry);

    expect(firstAttemptAt, "missing historical first attempt").toBeGreaterThanOrEqual(0);
    expect(retryAt, "missing historical retry").toBeGreaterThanOrEqual(0);
    expect(retryAt, "retry must follow the first attempt").toBeGreaterThan(firstAttemptAt);
    expect(text.slice(firstAttemptAt + firstAttempt.length, retryAt).trim()).toBe("");
  });
}
