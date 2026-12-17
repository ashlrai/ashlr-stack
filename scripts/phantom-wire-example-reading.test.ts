import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { setupFakePhantom } from "../packages/core/src/__tests__/_harness.ts";
import { wirePhantomForRecipe } from "../packages/core/src/ai/phantom-wire.ts";

setDefaultTimeout(30_000);

const QUOTED_SECURITY_REMINDER = "TODO(security): signature verification is NOT implemented here.";

function occurrenceCount(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe("Phantom wire example reading note", () => {
  it("presents the verification reminder before the open verification question", () => {
    const docUrl = new URL("../docs/phantom-wire-example-review.md", import.meta.url);
    const doc = readFileSync(docUrl, "utf8");
    const reminderPosition = doc.indexOf(QUOTED_SECURITY_REMINDER);
    const questionPosition = doc.indexOf(
      "## How will this handler verify the provider's signature before trusting the request body?",
    );

    expect(reminderPosition).toBeGreaterThanOrEqual(0);
    expect(questionPosition).toBeGreaterThan(reminderPosition);
  });

  it("quotes the security reminder exactly once and matches the generated stub", async () => {
    const docUrl = new URL("../docs/phantom-wiring-status.md", import.meta.url);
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
    } finally {
      harness.cleanup();
    }
  });
});
