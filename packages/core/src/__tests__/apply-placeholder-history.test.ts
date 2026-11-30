import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const docUrl = new URL("../../../../docs/apply-placeholder-history.md", import.meta.url);
const history = readFileSync(docUrl, "utf8");
const location = readFileSync(
  new URL("../../../../docs/apply-history-location.md", import.meta.url),
  "utf8",
);

test.each([
  [
    "../CHANGELOG.md",
    "010--2026-04-19-superseded-by-011",
    "## 0.1.0 — 2026-04-19 (superseded by 0.1.1)",
    "- **`stack apply [recipe-id]`**",
  ],
  [
    "../packages/site/src/data/CHANGELOG.md",
    "010--2026-04-19-superseded-by-011",
    "## 0.1.0 — 2026-04-19 (superseded by 0.1.1)",
    "- **`stack apply [recipe-id]`**",
  ],
  [
    "../CHANGELOG.md",
    "021-2026-10-16",
    "## 0.2.1 (2026-10-16)",
    "- **`stack apply` stops attempting to write placeholder secrets.**",
  ],
  [
    "../packages/site/src/data/CHANGELOG.md",
    "021-2026-10-16",
    "## 0.2.1 (2026-10-16)",
    "- **`stack apply` stops attempting to write placeholder secrets.**",
  ],
])("history links to the relevant entry in %s#%s", (path, anchor, heading, entryPrefix) => {
  expect(history).toContain(`](${path}#${anchor})`);
  expect(location).toContain(`](${path}#${anchor})`);
  const changelog = readFileSync(new URL(path, docUrl), "utf8");
  const release = changelog.split(`${heading}\n`)[1]?.split("\n## ")[0];
  expect(release).toBeDefined();
  const entry = release?.split("\n").find((line) => line.startsWith(entryPrefix));
  expect(entry).toContain("TODO_STACK_APPLY");
  expect(entry).toContain("failed");
  expect(entry).toMatch(
    /(?:does not write|never writes) to the vault or fills? (?:in )?missing values/,
  );
});

test("location distinguishes failed historical attempts from the fix", () => {
  expect(location).toContain("Phantom rejected those attempts");
  expect(location).toContain("The 0.2.1 fix removed the attempts");
  expect(location).toContain("provider setup may separately store real");
  expect(location).toContain("](../CHANGELOG.md#022-2026-10-25)");
});

test("location identifies the marker as part of earlier wiring", () => {
  expect(location).toMatch(
    /Originally, wiring attempted to add `TODO_STACK_APPLY` for each declared secret\./,
  );
  expect(location).toMatch(/Phantom rejected those attempts, so they did not create placeholders/);
});

test("location separates the failed placeholder attempt from current wiring", () => {
  const text = location.replace(/\s+/g, " ");
  expect(text).toContain(
    "Originally, wiring attempted to add `TODO_STACK_APPLY` for each declared secret.",
  );
  expect(text).toContain("Phantom rejected those attempts, so they did not create placeholders");
  expect(text).toContain("the reported `envelopes` count was always zero");
  expect(text).toContain(
    "The 0.2.1 fix removed the attempts and replaced `WireResult.envelopes` with `present` and `missing`.",
  );
  expect(text).toContain(
    "Wiring checks secret names without writing values; provider setup may separately store real credentials.",
  );
});

test("location points readers from the placeholder fix to its recorded history", () => {
  const fix = location.match(/^\d+\. \*\*0\.2\.1\b.*(?:\n {3}.*)*/m)?.[0];

  expect(fix).toContain("`stack apply` placeholder-secret bullet");
  expect(fix).toContain("](../CHANGELOG.md#021-2026-10-16)");
  expect(fix).toContain("](../packages/site/src/data/CHANGELOG.md#021-2026-10-16)");
  expect(location).toContain("](apply-placeholder-history.md)");
});
