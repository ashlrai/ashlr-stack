import { expect, test } from "bun:test";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { marked } from "marked";

const root = join(import.meta.dir, "..");
const docPath = join(root, "docs/apply-placeholder-command-history.md");
const doc = readFileSync(docPath, "utf8");
const changelogs = ["CHANGELOG.md", "packages/site/src/data/CHANGELOG.md"].map((path) =>
  readFileSync(join(root, path), "utf8"),
);
const historicalRotateSentence =
  "Previously, wiring ran `phantom add <KEY> TODO_STACK_APPLY --rotate` (then without `--rotate`) for every declared secret.";

function releaseSection(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`);
  expect(start, `missing heading: ${heading}`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + 1);
  const end = rest.slice(heading.length).search(/^## /m);
  return end === -1 ? rest : rest.slice(0, heading.length + end);
}

// Extract the value only when both release entries describe failed, past attempts.
function historicalPlaceholderValues(changelog: string): string[] | null {
  const fix = releaseSection(changelog, "## 0.2.1 (2026-10-16)");
  const initial = releaseSection(changelog, "## 0.1.0 — 2026-04-19 (superseded by 0.1.1)");
  const commands = [...fix.matchAll(/Previously, wiring ran `phantom add <KEY> ([A-Z0-9_]+) --rotate`[^\n]*?every call failed/g)];
  const placeholders = [...initial.matchAll(/Historically, wiring attempted to write a `([A-Z0-9_]+)` placeholder[^\n]*?those calls failed/g)];
  if (commands.length !== 1 || placeholders.length !== 1) return null;
  return [commands[0][1], placeholders[0][1]];
}

test("both changelogs agree on the historical placeholder value in both releases", () => {
  for (const changelog of changelogs) {
    expect(historicalPlaceholderValues(changelog)).toEqual(["TODO_STACK_APPLY", "TODO_STACK_APPLY"]);
  }
});

test("the original stack apply entry identifies the placeholder as historical", () => {
  for (const changelog of changelogs) {
    const initial = releaseSection(changelog, "## 0.1.0 — 2026-04-19 (superseded by 0.1.1)");
    const entry = initial.split("\n").find((line) => line.startsWith("- **`stack apply [recipe-id]`**"));
    expect(entry).toContain("Historically, wiring attempted to write a `TODO_STACK_APPLY` placeholder");
    expect(entry).toContain("those calls failed; the 0.2.1 fix above removed the attempts");
    expect(entry).toContain("Wiring no longer attempts to write placeholder values");
  }
});

test("the historical placeholder check detects drift and loss of historical context", () => {
  const source = changelogs[0];
  expect(historicalPlaceholderValues(source.replace("<KEY> TODO_STACK_APPLY --rotate", "<KEY> OTHER_VALUE --rotate")))
    .not.toEqual(["TODO_STACK_APPLY", "TODO_STACK_APPLY"]);
  expect(historicalPlaceholderValues(source.replace("a `TODO_STACK_APPLY` placeholder", "a `OTHER_VALUE` placeholder")))
    .not.toEqual(["TODO_STACK_APPLY", "TODO_STACK_APPLY"]);
  for (const phrase of ["Previously, wiring ran", "every call failed", "Historically, wiring attempted", "those calls failed"]) {
    expect(historicalPlaceholderValues(source.replace(phrase, ""))).toBeNull();
  }
});

test("both changelogs document the attempted command and its removal", () => {
  for (const changelog of changelogs) {
    const fix = releaseSection(changelog, "## 0.2.1 (2026-10-16)");
    const bugFixes = fix.slice(fix.indexOf("### Bug fixes") + "### Bug fixes".length);
    expect(
      bugFixes
        .trimStart()
        .startsWith("- **`stack apply` stops attempting to write placeholder secrets.**"),
    ).toBe(true);
    expect(fix).toContain("`phantom add <KEY> TODO_STACK_APPLY --rotate`");
    expect(fix).toContain("every call failed");
    expect(fix).toContain("`WireResult.envelopes` is replaced by `present` and `missing`");

    const initial = releaseSection(changelog, "## 0.1.0 — 2026-04-19 (superseded by 0.1.1)");
    expect(initial).toContain(
      "wiring attempted to write a `TODO_STACK_APPLY` placeholder for each declared secret",
    );
    expect(initial).toContain("the 0.2.1 fix above removed the attempts");
  }
});

function hasHistoricalRotateQualifier(changelog: string): boolean {
  const fix = releaseSection(changelog, "## 0.2.1 (2026-10-16)");
  const entry = fix.split("\n\n").find((paragraph) =>
    paragraph.startsWith("- **`stack apply` stops attempting to write placeholder secrets.**"),
  );
  return entry?.includes(historicalRotateSentence) ?? false;
}

function historicalCommand(changelog: string): [string, string] | null {
  const fix = releaseSection(changelog, "## 0.2.1 (2026-10-16)");
  const entries = fix.split("\n").filter((line) =>
    line.startsWith("- **`stack apply` stops attempting to write placeholder secrets.**"),
  );
  if (entries.length !== 1) return null;
  const matches = [...entries[0].matchAll(/Previously, wiring ran `([^`]+)` \(then without `([^`]+)`\)/g)];
  return matches.length === 1 ? [matches[0][1], matches[0][2]] : null;
}

test("both historical apply entries contain the same placeholder command and rotation flag", () => {
  const commands = changelogs.map(historicalCommand);
  expect(commands[0]).toEqual(["phantom add <KEY> TODO_STACK_APPLY --rotate", "--rotate"]);
  expect(commands[1]).toEqual(commands[0]);
});

test("historical command comparison detects drift in either changelog", () => {
  for (const index of [0, 1]) {
    for (const replacement of [
      "phantom add <KEY> OTHER_VALUE --rotate",
      "phantom add <KEY> TODO_STACK_APPLY",
    ]) {
      const changed = [...changelogs];
      changed[index] = changed[index].replace("phantom add <KEY> TODO_STACK_APPLY --rotate", replacement);
      expect(historicalCommand(changed[0])).not.toEqual(historicalCommand(changed[1]));
    }
    const changed = [...changelogs];
    changed[index] = changed[index].replace("then without `--rotate`", "then without `--other`");
    expect(historicalCommand(changed[0])).not.toEqual(historicalCommand(changed[1]));
  }
});

test("both changelog entries retain the historical --rotate qualifier", () => {
  for (const changelog of changelogs) {
    expect(hasHistoricalRotateQualifier(changelog)).toBe(true);
  }
});

test("the historical --rotate check detects missing qualifiers and historical context", () => {
  for (const changelog of changelogs) {
    for (const phrase of ["Previously, ", " --rotate", " (then without `--rotate`)"]) {
      expect(hasHistoricalRotateQualifier(changelog.replace(historicalRotateSentence, historicalRotateSentence.replace(phrase, ""))))
        .toBe(false);
    }
  }
});

test("the doc records the historical command and where its removal is documented", () => {
  expect(doc).toContain("`phantom add <KEY> TODO_STACK_APPLY --rotate`");
  expect(doc).toContain("`phantom add <KEY> TODO_STACK_APPLY`");
  expect(doc.replace(/\s+/g, " ")).toContain(
    "**`stack apply` stops attempting to write placeholder secrets.**",
  );
  for (const release of ["0.1.0", "0.2.1", "0.2.2", "0.3.0"]) {
    expect(doc).toContain(release);
  }
});

test("the attempted commands appear in historical order", () => {
  const section = doc.split("## The attempted command\n")[1]?.split("\n## ")[0] ?? "";
  const commands = [...section.matchAll(/`(phantom add <KEY> TODO_STACK_APPLY(?: --rotate)?)`/g)].map(
    (match) => match[1],
  );
  expect(commands).toEqual([
    "phantom add <KEY> TODO_STACK_APPLY --rotate",
    "phantom add <KEY> TODO_STACK_APPLY",
  ]);
});

test.each([
  {
    attempt: "first attempt",
    command: "phantom add <KEY> TODO_STACK_APPLY --rotate",
    explanation: "failed because Phantom Secrets has no `--rotate` option.",
  },
  {
    attempt: "retry",
    command: "phantom add <KEY> TODO_STACK_APPLY",
    explanation: "failed because Phantom Secrets refuses secret values in command arguments",
  },
])("the doc describes the $attempt as a failed historical command", ({ attempt, command, explanation }) => {
  const bullets = doc.match(/^- .+(?:\n {2}.+)*/gm) ?? [];
  const bullet = bullets.find((text) => text.includes(`\`${command}\``))?.replace(/\s+/g, " ");
  expect(bullet).toStartWith(`- The ${attempt}, \`${command}\``);
  expect(bullet).toContain(explanation);
});

test("the doc never presents the placeholder command as a current instruction", () => {
  for (const block of doc.matchAll(/```\w*\n[\s\S]*?```/g)) {
    expect(block[0]).not.toContain("TODO_STACK_APPLY");
  }
  for (const line of doc.split("\n")) {
    if (!line.includes("TODO_STACK_APPLY")) continue;
    const historical =
      /^>/.test(line) ||
      /attempt|histor|remov|fail|do not|no longer|previous|once|old/i.test(line);
    expect(historical, `non-historical mention: ${line}`).toBe(true);
  }
  expect(doc).toMatch(/[Dd]o not run/);
  expect(doc).toContain("historical record only");
  expect(doc).toContain("`phantom add <NAME>` in a trusted terminal");
});

test("blockquotes in the doc are verbatim changelog text", () => {
  const flatChangelog = changelogs[0].replace(/\s+/g, " ");
  const quotes = doc.match(/(^> .+\n?)+/gm) ?? [];
  expect(quotes.length).toBeGreaterThanOrEqual(2);
  for (const quote of quotes) {
    const text = quote
      .split("\n")
      .map((line) => line.replace(/^> ?/, ""))
      .join(" ")
      .trim();
    expect(flatChangelog, `quote not in changelog: ${text.slice(0, 60)}…`).toContain(text);
  }
});

function expectRelativeLinksResolve(markdown: string, repoRoot = realpathSync(root)): void {
  const headings = [...changelogs[0].matchAll(/^#+ (.+)$/gm)].map((heading) =>
    heading[1].toLowerCase().replace(/[^\w\s-]/g, "").replace(/ /g, "-"),
  );
  const destinations: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === "link" && token.href && !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(token.href)) {
      destinations.push(token.href);
    }
  });

  expect(destinations.length).toBeGreaterThan(0);
  const docUrl = pathToFileURL(docPath);
  for (const destination of destinations) {
    const url = new URL(destination, docUrl);
    const path = fileURLToPath(url);
    expect(statSync(path, { throwIfNoEntry: false })?.isFile(), `broken link: ${destination}`).toBe(
      true,
    );
    const location = relative(repoRoot, realpathSync(path));
    const outsideRepo = isAbsolute(location) || location === ".." || location.startsWith(`..${sep}`);
    expect(outsideRepo, `link outside repository: ${destination}`).toBe(false);
    if (url.hash && path === join(root, "CHANGELOG.md")) {
      expect(headings, `broken changelog anchor: ${destination}`).toContain(
        decodeURIComponent(url.hash.slice(1)),
      );
    }
  }
}

test("every relative link resolves to a repository file and every changelog fragment names a heading", () => {
  expectRelativeLinksResolve(doc);
});

test("the offline link check rejects missing files, directories, and files outside the root", () => {
  expect(() => expectRelativeLinksResolve("[Missing](./missing-command-history-fixture.md)")).toThrow(
    "broken link: ./missing-command-history-fixture.md",
  );
  expect(() => expectRelativeLinksResolve("[Directory](../docs/)")).toThrow("broken link: ../docs/");
  expect(() =>
    expectRelativeLinksResolve("[Outside](../CHANGELOG.md)", realpathSync(join(root, "docs"))),
  ).toThrow("link outside repository: ../CHANGELOG.md");
});
