import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { setupFakePhantom } from "../packages/core/src/__tests__/_harness.ts";
import { wirePhantomForRecipe } from "../packages/core/src/ai/phantom-wire.ts";
import { extractMarkdownLinks, stripMarkdownCode } from "./repo-hygiene.ts";

setDefaultTimeout(30_000);

const QUOTED_SECURITY_REMINDER = "TODO(security): signature verification is NOT implemented here.";
const REVIEW_URL = new URL("../docs/phantom-wire-example-review.md", import.meta.url);
const WIRING_GUIDE_URL = new URL("../docs/phantom-wiring-status.md", import.meta.url);
const REPO_ROOT = realpathSync(new URL("../", import.meta.url));
const BODY_READ_LINE = "//   const body = await req.text();";
const SUCCESS_LINE = '//   return new Response("ok", { status: 200 });';

function relativeFileLinks(markdown: string): string[] {
  const stripped = stripMarkdownCode(markdown);
  const links = extractMarkdownLinks(stripped);
  const referenceDefinitions = new Map<string, string>();

  for (const match of stripped.matchAll(/^\[([^\]]+)\]:\s*(\S+)$/gm)) {
    referenceDefinitions.set(match[1]!.trim().toLowerCase(), match[2]!);
  }

  for (const match of stripped.matchAll(/\[[^\]]+\]\[([^\]]+)\]/g)) {
    const target = referenceDefinitions.get(match[1]!.trim().toLowerCase());
    if (target) links.push(target);
  }

  return links.filter((target) => !/^(?:[/\\#?])/i.test(target));
}

function resolvesInsideRepository(link: string, document: URL, root = REPO_ROOT): boolean {
  const target = new URL(link, document);
  if (!statSync(target, { throwIfNoEntry: false })?.isFile()) return false;
  const path = relative(root, realpathSync(target));
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

function occurrenceCount(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function generatedReminderBlock(text: string): string {
  const lines = text.split("\n");
  const bodyLine = lines.indexOf(BODY_READ_LINE);
  const successLine = lines.indexOf(SUCCESS_LINE);
  expect(bodyLine).toBeGreaterThanOrEqual(0);
  expect(successLine).toBeGreaterThan(bodyLine + 1);
  const reminderLines = lines.slice(bodyLine + 1, successLine);
  expect(reminderLines.length).toBeGreaterThan(0);
  return reminderLines.join("\n");
}

function documentedReminderBlock(doc: string): string {
  const block = doc.match(
    /```ts\n(?:[^\n]*\n)*?\/\/   const body = await req\.text\(\);\n([\s\S]*?)\n\/\/   return new Response\("ok", \{ status: 200 \}\);\n\/\/ }\n```/,
  )?.[1];
  expect(block).toBeDefined();
  if (!block) throw new Error("Missing documented reminder block");
  return block;
}

function expectQuotedReminderOccursOnceInExcerpt(excerpt: string, reminder: string): void {
  const quotedReminder = `//   // ${reminder}`;
  expect(occurrenceCount(excerpt, quotedReminder)).toBe(1);
}

function expectQuotedReminderOccursOnceInReadingGuide(doc: string, reminder: string): void {
  const quotedReminder = `> \`${reminder}\``;
  expect(occurrenceCount(doc, quotedReminder)).toBe(1);
}

describe("Phantom wire example reading note", () => {
  // The original reading note was consolidated into these two documents.
  for (const url of [REVIEW_URL, WIRING_GUIDE_URL]) {
    it(`resolves every relative file link in ${url.pathname.split("/").pop()} offline`, () => {
      const links = relativeFileLinks(readFileSync(url, "utf8"));
      expect(links.length).toBeGreaterThan(0);
      for (const link of links) {
        expect(resolvesInsideRepository(link, url), `broken link: ${link}`).toBe(true);
      }
    });
  }

  it("checks inline and reference links while ignoring external URLs, anchors and code", () => {
    const source = "../packages/core/src/ai/phantom-wire.ts#L10";
    const guide = "phantom-wiring-status.md?view=source#webhook-examples";
    const fixture = [
      `[Source](${source})`,
      "[Guide][guide]",
      "[External](https://example.invalid/missing.md)",
      "[External](//example.invalid/missing.md)",
      "[Same page](#webhook-examples)",
      "`[Code](missing.md)`",
      "```md\n[Code block](missing.md)\n```",
      "",
      `[guide]: ${guide}`,
    ].join("\n\n");
    expect(relativeFileLinks(fixture)).toEqual([source, guide]);
    for (const link of relativeFileLinks(fixture)) {
      expect(resolvesInsideRepository(link, REVIEW_URL), link).toBe(true);
    }
  });

  it("rejects missing files, directories and files outside the repository boundary", () => {
    expect(resolvesInsideRepository("missing-reading-note-fixture.md", REVIEW_URL)).toBe(false);
    expect(resolvesInsideRepository("../docs/", REVIEW_URL)).toBe(false);
    const docsRoot = realpathSync(new URL(".", REVIEW_URL));
    expect(resolvesInsideRepository("../CHANGELOG.md", REVIEW_URL, docsRoot)).toBe(false);
  });

  it("quotes the security reminder exactly once in the reading guide before the open verification question", () => {
    const doc = readFileSync(REVIEW_URL, "utf8");
    const quotedReminder = `> \`${QUOTED_SECURITY_REMINDER}\``;
    const reminderPosition = doc.indexOf(quotedReminder);
    const questionPosition = doc.indexOf(
      "## How will this handler verify the provider's signature before trusting the request body?",
    );

    expectQuotedReminderOccursOnceInReadingGuide(doc, QUOTED_SECURITY_REMINDER);
    expect(reminderPosition).toBeGreaterThanOrEqual(0);
    expect(questionPosition).toBeGreaterThan(reminderPosition);
  });

  it("fails the reminder checks when the quoted reminder is missing or duplicated", () => {
    const excerptReminder = `//   // ${QUOTED_SECURITY_REMINDER}`;
    const readingGuideReminder = `> \`${QUOTED_SECURITY_REMINDER}\``;
    expect(() => expectQuotedReminderOccursOnceInExcerpt("//   // other line", QUOTED_SECURITY_REMINDER)).toThrow();
    expect(() =>
      expectQuotedReminderOccursOnceInExcerpt(
        `${excerptReminder}\n${excerptReminder}`,
        QUOTED_SECURITY_REMINDER,
      ),
    ).toThrow();
    expect(() => expectQuotedReminderOccursOnceInReadingGuide("no quoted reminder", QUOTED_SECURITY_REMINDER)).toThrow();
    expect(() =>
      expectQuotedReminderOccursOnceInReadingGuide(
        `${readingGuideReminder}\n${readingGuideReminder}`,
        QUOTED_SECURITY_REMINDER,
      ),
    ).toThrow();
  });

  it("quotes the security reminder exactly once and matches the generated stub", async () => {
    const docUrl = WIRING_GUIDE_URL;
    const doc = readFileSync(docUrl, "utf8");
    const sourceLink = doc.match(/\]\((\.\.\/packages\/core\/src\/ai\/phantom-wire\.ts)\)/)?.[1];
    expect(sourceLink).toBeDefined();
    if (!sourceLink) throw new Error("Missing source link");
    expect(existsSync(new URL(sourceLink, docUrl))).toBe(true);
    const source = readFileSync(new URL(sourceLink, docUrl), "utf8");
    expect(source).toContain("function webhookStubFor(");
    expect(source).toContain("function verificationHintFor(");

    const reminder = doc.match(/\/\/   \/\/ (TODO\(security\): .+?\.)/)?.[1];
    expect(reminder).toBe(QUOTED_SECURITY_REMINDER);
    if (!reminder) throw new Error("Missing quoted security reminder");
    expect(occurrenceCount(doc, reminder)).toBe(1);
    expect(doc).toContain(`//   // ${reminder}`);
    expect(doc).toContain("any non-empty value in the signature header");
    expect(doc).toContain("unauthenticated, attacker-controlled input");
    expect(doc).toContain("it is a reminder, not a verifier");

    const documentedBlock = documentedReminderBlock(doc);
    expectQuotedReminderOccursOnceInExcerpt(documentedBlock, reminder);
    expect(documentedBlock.split("\n").every((line) => line.startsWith("//   // "))).toBe(true);

    const harness = setupFakePhantom();
    try {
      const result = await wirePhantomForRecipe(
        { id: "reading", query: "", createdAt: "", providers: [{ name: "stripe" }] },
        { cwd: harness.dir },
      );
      expect(result.webhooks).toHaveLength(1);
      const stub = readFileSync(result.webhooks[0], "utf8");
      expect(occurrenceCount(stub, reminder)).toBe(1);
      expect(stub).toContain(`//   // ${reminder}`);
      expect(stub).toContain("//   const body = await req.text();\n//   // TODO(security):");
      expect(stub.split("\n").every((line) => !line || line.startsWith("//"))).toBe(true);
      expect(generatedReminderBlock(stub)).toBe(documentedBlock);
    } finally {
      harness.cleanup();
    }
  });
});
