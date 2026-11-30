import { describe, expect, it } from "bun:test";
import { webhookStubFor } from "../packages/core/src/ai/phantom-wire.ts";

describe("Phantom wire generated example comment inventory", () => {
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
          "// TODO(security): signature verification is NOT implemented here. The",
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
