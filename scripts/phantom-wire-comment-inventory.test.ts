import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { webhookStubFor } from "../packages/core/src/ai/phantom-wire.ts";

const VERIFICATION_REMINDER = "TODO(security): signature verification is NOT implemented here.";

describe("Phantom wire generated example comment inventory", () => {
  it("links to the generator and shows its verification reminder in the wiring guide", () => {
    const guide = readFileSync(new URL("../docs/phantom-wiring-status.md", import.meta.url), "utf8");
    expect(guide).toContain("](../packages/core/src/ai/phantom-wire.ts)");

    const webhookExamples = guide.split("\n## Webhook examples\n")[1]?.split("\n## ")[0];
    expect(webhookExamples).toContain(`//   // ${VERIFICATION_REMINDER}`);
  });

  it.each(["stripe", "clerk", "supabase", "github"])(
    "keeps the signature-verification warning and guidance as comments in the %s example",
    (provider) => {
      const stub = webhookStubFor(provider);
      const example = stub.match(/^\/\/ export async function [\s\S]*?^\/\/ }$/m)?.[0];
      if (!example) throw new Error(`Missing ${provider} webhook example`);

      // Remove only the example's outer comment layer. The reminder must
      // remain a comment when someone enables the handler.
      const lines = example
        .replace(/^\/\/ ?/gm, "")
        .split("\n")
        .map((line) => line.trim());
      expect(lines.join("\n")).toContain(
        [
          `// ${VERIFICATION_REMINDER} The`,
          "// header check above proves only that a signature header arrived; its",
          "// value is never compared to anything. Until this TODO is done, `body`",
          "// is unauthenticated, attacker-controlled input — anyone who can POST",
          `// to this endpoint can forge a ${provider} webhook.`,
        ].join("\n"),
      );
      expect(lines).toContain("// Verify over the exact raw body bytes with the webhook secret");
      expect(lines).toContain(
        `// (\`phantom reveal ${provider.toUpperCase()}_WEBHOOK_SECRET\`) and compare in`,
      );
      expect(lines).toContain(
        "// constant time; reject missing or invalid signatures, and only then",
      );
      expect(lines).toContain("// parse, trust, or act on the body.");
    },
  );
});
