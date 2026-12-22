import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { setupFakePhantom } from "../packages/core/src/__tests__/_harness.ts";
import {
  WEBHOOK_PROVIDERS,
  verificationHintFor,
  webhookStubFor,
  wirePhantomForRecipe,
} from "../packages/core/src/ai/phantom-wire.ts";
import { occurrenceCount, relativeLinkTargets } from "./markdown-test-helpers.ts";

setDefaultTimeout(30_000);

const QUOTED_SECURITY_REMINDER = "TODO(security): signature verification is NOT implemented here.";
const WIRING_GUIDE_URL = new URL("../docs/phantom-wiring-status.md", import.meta.url);
const REPO_ROOT = realpathSync(new URL("../", import.meta.url));
const BODY_READ_LINE = "//   const body = await req.text();";
const SUCCESS_LINE = '//   return new Response("ok", { status: 200 });';

/** Links to other files: same-page `#anchor` links are left out. */
function relativeFileLinks(markdown: string): string[] {
  return relativeLinkTargets(markdown).filter((target) => !target.startsWith("#"));
}

function resolvesInsideRepository(link: string, document: URL, root = REPO_ROOT): boolean {
  const target = new URL(link, document);
  if (!statSync(target, { throwIfNoEntry: false })?.isFile()) return false;
  const path = relative(root, realpathSync(target));
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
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

describe("Phantom wiring guide example", () => {
  it("resolves every relative file link in the wiring guide offline", () => {
    const links = relativeFileLinks(readFileSync(WIRING_GUIDE_URL, "utf8"));
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(resolvesInsideRepository(link, WIRING_GUIDE_URL), `broken link: ${link}`).toBe(true);
    }
  });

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
      expect(resolvesInsideRepository(link, WIRING_GUIDE_URL), link).toBe(true);
    }
  });

  it("rejects missing files, directories and files outside the repository boundary", () => {
    expect(resolvesInsideRepository("missing-reading-note-fixture.md", WIRING_GUIDE_URL)).toBe(false);
    expect(resolvesInsideRepository("../docs/", WIRING_GUIDE_URL)).toBe(false);
    const docsRoot = realpathSync(new URL(".", WIRING_GUIDE_URL));
    expect(resolvesInsideRepository("../CHANGELOG.md", WIRING_GUIDE_URL, docsRoot)).toBe(false);
  });

  // The guide quotes the Stripe example only. The other providers' reminders
  // differ from it in the provider name, the secret name and the hint line.
  it.each([...WEBHOOK_PROVIDERS].sort())(
    "generates the documented reminder wording for %s",
    (provider) => {
      const documented = documentedReminderBlock(readFileSync(WIRING_GUIDE_URL, "utf8"));
      const expected = documented
        .replace("forge a stripe webhook", `forge a ${provider} webhook`)
        .replace(verificationHintFor("stripe"), verificationHintFor(provider))
        .replace("STRIPE_WEBHOOK_SECRET", `${provider.toUpperCase()}_WEBHOOK_SECRET`);
      expect(documented).toContain(verificationHintFor("stripe"));
      expect(generatedReminderBlock(webhookStubFor(provider))).toBe(expected);
    },
  );

  it("fails the reminder check when the quoted reminder is missing or duplicated", () => {
    const excerptReminder = `//   // ${QUOTED_SECURITY_REMINDER}`;
    expect(() => expectQuotedReminderOccursOnceInExcerpt("//   // other line", QUOTED_SECURITY_REMINDER)).toThrow();
    expect(() =>
      expectQuotedReminderOccursOnceInExcerpt(
        `${excerptReminder}\n${excerptReminder}`,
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
