import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { WEBHOOK_PROVIDERS, webhookStubFor } from "../packages/core/src/ai/phantom-wire.ts";

const REVIEW_URL = new URL("../docs/phantom-wire-example-review.md", import.meta.url);
const WIRING_GUIDE_URL = new URL("../docs/phantom-wiring-status.md", import.meta.url);
const OPEN_VERIFICATION_QUESTION =
  "## How will this handler verify the provider's signature before trusting the request body?";
const SECURITY_TODO = "TODO(security): signature verification is NOT implemented here.";
const BODY_READ_LINE = "//   const body = await req.text();";
const QUOTED_REVIEW_REMINDER = `> \`${SECURITY_TODO}\``;
const QUOTED_SECURITY_REMINDER_PREFIX = `//   // ${SECURITY_TODO}`;
const REMINDER_END_LINE = "//   // parse, trust, or act on the body.";
const SUCCESS_RESPONSE_LINE = '//   return new Response("ok", { status: 200 });';
const COMMENTED_HANDLER_PATTERN = /^\/\/ export async function [\s\S]*?^\/\/ \}$/m;

function commentedHandlerExample(markdown: string, label: string): string {
  const example = markdown.match(COMMENTED_HANDLER_PATTERN)?.[0];
  if (!example) throw new Error(`${label} is missing its commented handler example`);
  return example;
}

function requireBodyReadBeforeQuotedSecurityReminder(example: string, label: string): void {
  const lines = example.split("\n");
  const bodyRead = lines.indexOf(BODY_READ_LINE);
  if (bodyRead < 0) {
    throw new Error(`${label} is missing the request body read line`);
  }
  const quotedReminder = lines.findIndex((line) =>
    line.startsWith(QUOTED_SECURITY_REMINDER_PREFIX),
  );
  if (quotedReminder < 0) {
    throw new Error(`${label} is missing the quoted security reminder`);
  }
  if (quotedReminder <= bodyRead) {
    throw new Error(`${label} reads the request body after the quoted security reminder`);
  }
}

describe("phantom wire verification questions", () => {
  it("keeps the verification reminder in the open verification section", () => {
    const doc = readFileSync(REVIEW_URL, "utf8");
    const questionPosition = doc.indexOf(OPEN_VERIFICATION_QUESTION);
    const reminderPosition = doc.indexOf(QUOTED_REVIEW_REMINDER);

    expect(questionPosition).toBeGreaterThanOrEqual(0);
    expect(reminderPosition).toBeGreaterThan(questionPosition);
  });

  it("keeps the documented example's body read before the quoted security reminder", () => {
    const wiringGuide = readFileSync(WIRING_GUIDE_URL, "utf8");
    requireBodyReadBeforeQuotedSecurityReminder(
      commentedHandlerExample(wiringGuide, "documented example"),
      "documented example",
    );
  });

  it("rejects documented examples that omit the body read, omit the quoted security reminder, or reverse their order", () => {
    const wiringGuide = readFileSync(WIRING_GUIDE_URL, "utf8");
    const documentedExample = commentedHandlerExample(wiringGuide, "documented example");

    expect(() =>
      requireBodyReadBeforeQuotedSecurityReminder(
        documentedExample.replace(`${BODY_READ_LINE}\n`, ""),
        "documented example without body read",
      ),
    ).toThrow("documented example without body read is missing the request body read line");

    expect(() =>
      requireBodyReadBeforeQuotedSecurityReminder(
        documentedExample.replace(`${QUOTED_SECURITY_REMINDER_PREFIX} The\n`, ""),
        "documented example without quoted security reminder",
      ),
    ).toThrow(
      "documented example without quoted security reminder is missing the quoted security reminder",
    );

    expect(() =>
      requireBodyReadBeforeQuotedSecurityReminder(
        documentedExample.replace(
          `${BODY_READ_LINE}\n${QUOTED_SECURITY_REMINDER_PREFIX} The`,
          `${QUOTED_SECURITY_REMINDER_PREFIX} The\n${BODY_READ_LINE}`,
        ),
        "documented example with reversed order",
      ),
    ).toThrow(
      "documented example with reversed order reads the request body after the quoted security reminder",
    );
  });

  it.each([...WEBHOOK_PROVIDERS].sort())(
    "keeps the body read, verification reminder, and success response in order for the generated %s example",
    (provider) => {
      const stub = webhookStubFor(provider);
      requireBodyReadBeforeQuotedSecurityReminder(stub, `${provider} generated example`);

      const lines = stub.split("\n");
      const reminderStart = lines.findIndex((line) =>
        line.startsWith(QUOTED_SECURITY_REMINDER_PREFIX),
      );
      const reminderEnd = lines.indexOf(REMINDER_END_LINE, reminderStart + 1);
      const successResponse = lines.indexOf(SUCCESS_RESPONSE_LINE);

      expect(reminderEnd).toBeGreaterThan(reminderStart);
      expect(successResponse).toBeGreaterThan(reminderEnd);
    },
  );
});
