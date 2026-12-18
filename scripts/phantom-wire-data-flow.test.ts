import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { verificationHintFor, webhookStubFor } from "../packages/core/src/ai/phantom-wire.ts";

const DATA_FLOW_DOC_URL = new URL("../docs/phantom-wire-data-flow.md", import.meta.url);
const COVERED_PROVIDERS = ["stripe", "clerk"] as const;
const BODY_READ_LINE = "//   const body = await req.text();";
const SUCCESS_RESPONSE_LINE = '//   return new Response("ok", { status: 200 });';

function documentedReminderTemplate(doc: string): string[] {
  const block = doc.match(
    /```ts\n([\s\S]*?)\n```/,
  )?.[1];
  expect(block).toBeDefined();
  if (!block) throw new Error("Missing documented webhook verification reminder block");
  return block.split("\n");
}

function generatedReminderBlock(provider: string): string[] {
  const stub = webhookStubFor(provider);
  const lines = stub.split("\n");
  const bodyRead = lines.indexOf(BODY_READ_LINE);
  const success = lines.indexOf(SUCCESS_RESPONSE_LINE);
  expect(bodyRead).toBeGreaterThanOrEqual(0);
  expect(success).toBeGreaterThan(bodyRead + 1);
  return lines.slice(bodyRead + 1, success);
}

function expectedReminderFromTemplate(template: string[], provider: string): string[] {
  return template.map((line) =>
    line
      .replaceAll("<provider>", provider)
      .replaceAll("<PROVIDER>", provider.toUpperCase())
      .replaceAll("<verification hint>", verificationHintFor(provider)),
  );
}

function expectReminderMatchesDocumented(
  reminder: string[],
  template: string[],
  provider: string,
): void {
  expect(reminder).toEqual(expectedReminderFromTemplate(template, provider));
}

describe("Phantom wire data flow doc", () => {
  const doc = readFileSync(DATA_FLOW_DOC_URL, "utf8");
  const template = documentedReminderTemplate(doc);

  it("documents the webhook verification reminder template once", () => {
    expect(doc.match(/## Webhook verification reminder/g)).toHaveLength(1);
    expect(template).toEqual([
      "//   // TODO(security): signature verification is NOT implemented here. The",
      "//   // header check above proves only that a signature header arrived; its",
      "//   // value is never compared to anything. Until this TODO is done, `body`",
      "//   // is unauthenticated, attacker-controlled input — anyone who can POST",
      "//   // to this endpoint can forge a <provider> webhook.",
      "//   // <verification hint>",
      "//   // Verify over the exact raw body bytes with the webhook secret",
      "//   // (`phantom reveal <PROVIDER>_WEBHOOK_SECRET`) and compare in",
      "//   // constant time; reject missing or invalid signatures, and only then",
      "//   // parse, trust, or act on the body.",
    ]);
  });

  it.each(COVERED_PROVIDERS)(
    "matches the documented reminder wording for the covered %s generated stub",
    (provider) => {
      expectReminderMatchesDocumented(generatedReminderBlock(provider), template, provider);
    },
  );

  it("fails when either covered stub no longer matches the documented reminder wording", () => {
    const stripeReminder = generatedReminderBlock("stripe");
    const clerkReminder = generatedReminderBlock("clerk");

    const mismatchedStripe = stripeReminder.map((line) =>
      line.replace("constant time", "timing-safe way"),
    );
    const mismatchedClerk = clerkReminder.map((line) =>
      line.replace("header check above", "header check here"),
    );

    expect(() => expectReminderMatchesDocumented(mismatchedStripe, template, "stripe")).toThrow();
    expect(() => expectReminderMatchesDocumented(mismatchedClerk, template, "clerk")).toThrow();
  });
});
