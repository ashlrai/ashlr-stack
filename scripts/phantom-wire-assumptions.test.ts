import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { setupFakePhantom } from "../packages/core/src/__tests__/_harness.ts";
import {
  WEBHOOK_PROVIDERS,
  webhookStubFor,
  wirePhantomForRecipe,
} from "../packages/core/src/ai/phantom-wire.ts";

setDefaultTimeout(30_000);

const VERIFICATION_REMINDER = "TODO(security): signature verification is NOT implemented here.";
const COMMENTED_EXAMPLE_BLOCK = /^\/\/ export async function [\s\S]*?^\/\/ }$/m;

type ExampleBlock = {
  text: string;
  start: number;
  end: number;
};

function exampleBlockBounds(stub: string): ExampleBlock {
  const match = COMMENTED_EXAMPLE_BLOCK.exec(stub);
  expect(match).toBeDefined();
  if (!match?.[0] || match.index === undefined) {
    throw new Error("Missing commented example block");
  }
  return {
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
  };
}

function occurrenceOffsets(text: string, needle: string): number[] {
  const offsets: number[] = [];
  let offset = text.indexOf(needle);
  while (offset !== -1) {
    offsets.push(offset);
    offset = text.indexOf(needle, offset + needle.length);
  }
  return offsets;
}

function reminderOccursInsideExampleBlock(stub: string): boolean {
  const block = exampleBlockBounds(stub);
  const reminders = occurrenceOffsets(stub, VERIFICATION_REMINDER);
  return reminders.length > 0 && reminders.every((offset) => offset >= block.start && offset < block.end);
}

describe("Phantom wire assumptions", () => {
  it("locates the generated example block boundaries and keeps the verification reminder inside them", async () => {
    const providers = [...WEBHOOK_PROVIDERS].sort();
    const harness = setupFakePhantom();

    try {
      const result = await wirePhantomForRecipe(
        {
          id: "phantom-wire-assumptions",
          query: "",
          createdAt: "",
          providers: providers.map((name) => ({ name })),
        },
        { cwd: harness.dir },
      );
      expect(result.webhooks).toHaveLength(providers.length);

      for (const path of result.webhooks) {
        const stub = readFileSync(path, "utf8");
        const block = exampleBlockBounds(stub);
        const reminders = occurrenceOffsets(stub, VERIFICATION_REMINDER);

        expect(block.text.startsWith("// export async function ")).toBe(true);
        expect(block.text.endsWith("// }")).toBe(true);
        expect(reminders).toHaveLength(1);
        expect(reminderOccursInsideExampleBlock(stub)).toBe(true);
        expect(block.text).toContain(VERIFICATION_REMINDER);
      }
    } finally {
      harness.cleanup();
    }
  });

  it("detects when the verification reminder drifts outside the located example block", () => {
    const generated = webhookStubFor("stripe");
    const block = exampleBlockBounds(generated);
    const movedReminder = generated
      .replace(VERIFICATION_REMINDER, "")
      .replace(block.text, `// ${VERIFICATION_REMINDER}\n${block.text}`);

    expect(reminderOccursInsideExampleBlock(generated)).toBe(true);
    expect(reminderOccursInsideExampleBlock(movedReminder)).toBe(false);
  });
});
