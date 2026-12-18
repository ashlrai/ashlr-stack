import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { WEBHOOK_PROVIDERS, verificationHintFor, webhookStubFor } from "../packages/core/src/ai/phantom-wire.ts";

const VERIFICATION_REMINDER = "TODO(security): signature verification is NOT implemented here.";
const BODY_READ_LINE = "const body = await req.text();";
const SUCCESS_RESPONSE_LINE = 'return new Response("ok", { status: 200 });';
const DOCUMENTED_REMINDER_LINE = `//   // ${VERIFICATION_REMINDER}`;

function occurrenceCount(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function expectDocumentedReminderOccursOnce(inventory: string): void {
  expect(occurrenceCount(inventory, DOCUMENTED_REMINDER_LINE)).toBe(1);
}

function commentedReminderBlock(example: string): string[] {
  const activatedLines = example.replace(/^\/\/ ?/gm, "").split("\n");
  const bodyRead = activatedLines.indexOf(`  ${BODY_READ_LINE}`);
  const success = activatedLines.indexOf(`  ${SUCCESS_RESPONSE_LINE}`);
  if (bodyRead === -1 || success === -1 || success <= bodyRead + 1) {
    throw new Error("Missing generated handler reminder boundaries");
  }
  return activatedLines.slice(bodyRead + 1, success);
}

function reminderRemainsCommented(example: string): boolean {
  const reminder = commentedReminderBlock(example);
  return reminder.length > 0 && reminder.every((line) => line.startsWith("  // "));
}

describe("Phantom wire generated example comment inventory", () => {
  it("links to the generator and shows its verification reminder exactly once in the wiring guide inventory", () => {
    const guide = readFileSync(new URL("../docs/phantom-wiring-status.md", import.meta.url), "utf8");
    expect(guide).toContain("](../packages/core/src/ai/phantom-wire.ts)");

    const webhookExamples = guide.split("\n## Webhook examples\n")[1]?.split("\n## ")[0];
    expect(webhookExamples).toBeDefined();
    if (!webhookExamples) throw new Error("Missing webhook examples inventory");

    expectDocumentedReminderOccursOnce(webhookExamples);
    expect(webhookExamples).toContain("Even uncommented, the TODO stays a comment: it is a reminder, not a verifier.");
  });

  it.each([...WEBHOOK_PROVIDERS].sort())(
    "keeps the documented verification reminder commented in the generated %s example",
    (provider) => {
      const stub = webhookStubFor(provider);
      const example = stub.match(/^\/\/ export async function [\s\S]*?^\/\/ }$/m)?.[0];
      if (!example) throw new Error(`Missing ${provider} webhook example`);

      expect(reminderRemainsCommented(example)).toBe(true);
      expect(commentedReminderBlock(example)).toEqual([
        `  // ${VERIFICATION_REMINDER} The`,
        "  // header check above proves only that a signature header arrived; its",
        "  // value is never compared to anything. Until this TODO is done, `body`",
        "  // is unauthenticated, attacker-controlled input — anyone who can POST",
        `  // to this endpoint can forge a ${provider} webhook.`,
        `  // ${verificationHintFor(provider)}`,
        "  // Verify over the exact raw body bytes with the webhook secret",
        `  // (\`phantom reveal ${provider.toUpperCase()}_WEBHOOK_SECRET\`) and compare in`,
        "  // constant time; reject missing or invalid signatures, and only then",
        "  // parse, trust, or act on the body.",
      ]);
    },
  );

  it("detects missing or duplicated documented reminders in the wiring guide inventory", () => {
    const inventory = readFileSync(new URL("../docs/phantom-wiring-status.md", import.meta.url), "utf8")
      .split("\n## Webhook examples\n")[1]?.split("\n## ")[0];
    expect(inventory).toBeDefined();
    if (!inventory) throw new Error("Missing webhook examples inventory");

    expectDocumentedReminderOccursOnce(inventory);
    expect(() => expectDocumentedReminderOccursOnce(inventory.replace(DOCUMENTED_REMINDER_LINE, ""))).toThrow();
    expect(() =>
      expectDocumentedReminderOccursOnce(
        `${inventory}\n${DOCUMENTED_REMINDER_LINE}`,
      ),
    ).toThrow();
  });

  it("detects when the documented verification reminder becomes executable after uncommenting", () => {
    const provider = "stripe";
    const example = webhookStubFor(provider).match(/^\/\/ export async function [\s\S]*?^\/\/ }$/m)?.[0];
    if (!example) throw new Error(`Missing ${provider} webhook example`);

    expect(reminderRemainsCommented(example)).toBe(true);

    const uncommentedReminder = example.replace(
      "//   // Verify over the exact raw body bytes with the webhook secret",
      "//   Verify over the exact raw body bytes with the webhook secret",
    );

    expect(reminderRemainsCommented(uncommentedReminder)).toBe(false);
    expect(commentedReminderBlock(uncommentedReminder)).toContain(
      "  Verify over the exact raw body bytes with the webhook secret",
    );
  });
});
