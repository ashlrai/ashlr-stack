import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { WEBHOOK_PROVIDERS, webhookStubFor } from "../packages/core/src/ai/phantom-wire.ts";

const REVIEW_URL = new URL("../docs/phantom-wire-example-review.md", import.meta.url);
const OPEN_VERIFICATION_QUESTION =
  "## How will this handler verify the provider's signature before trusting the request body?";
const SECURITY_TODO = "TODO(security): signature verification is NOT implemented here.";
const BODY_READ_LINE = "//   const body = await req.text();";
const REMINDER_END_LINE = "//   // parse, trust, or act on the body.";
const SUCCESS_RESPONSE_LINE = '//   return new Response("ok", { status: 200 });';

describe("phantom wire verification questions", () => {
  it("presents the verification reminder before the open verification question", () => {
    const doc = readFileSync(REVIEW_URL, "utf8");
    const reminderPosition = doc.indexOf(SECURITY_TODO);
    const questionPosition = doc.indexOf(OPEN_VERIFICATION_QUESTION);

    expect(reminderPosition).toBeGreaterThanOrEqual(0);
    expect(questionPosition).toBeGreaterThan(reminderPosition);
  });

  it.each([...WEBHOOK_PROVIDERS].sort())(
    "keeps the body read, verification reminder, and success response in order for the generated %s example",
    (provider) => {
      const lines = webhookStubFor(provider).split("\n");
      const bodyRead = lines.indexOf(BODY_READ_LINE);
      const reminderStart = lines.findIndex((line) => line.includes(SECURITY_TODO));
      const reminderEnd = lines.indexOf(REMINDER_END_LINE, reminderStart + 1);
      const successResponse = lines.indexOf(SUCCESS_RESPONSE_LINE);

      expect(bodyRead).toBeGreaterThanOrEqual(0);
      expect(reminderStart).toBeGreaterThan(bodyRead);
      expect(reminderEnd).toBeGreaterThan(reminderStart);
      expect(successResponse).toBeGreaterThan(reminderEnd);
    },
  );
});
