import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { WEBHOOK_PROVIDERS, webhookStubFor } from "../packages/core/src/ai/phantom-wire.ts";
import { occurrenceCount } from "./markdown-test-helpers.ts";

const wiringGuide = readFileSync(
  new URL("../docs/phantom-wiring-status.md", import.meta.url),
  "utf8",
);
const COMMENTED_HANDLER_PATTERN = /^\/\/ export async function [\s\S]*?^\/\/ \}$/m;

function documentedSecurityTodo(markdown: string): string {
  const todo = markdown.match(/TODO\(security\): [^\n.]+\./)?.[0];
  if (!todo) throw new Error("The wiring guide does not document a security TODO");
  return todo;
}

const DOCUMENTED_SECURITY_TODO = documentedSecurityTodo(wiringGuide);

function commentedExampleFor(stub: string, label: string): string {
  const example = stub.match(COMMENTED_HANDLER_PATTERN)?.[0];
  if (!example) throw new Error(`${label} is missing its commented handler example`);
  return example;
}

function requireExactlyOneSecurityTodo(stub: string, label: string): void {
  const example = commentedExampleFor(stub, label);
  const exampleCount = occurrenceCount(example, DOCUMENTED_SECURITY_TODO);
  if (exampleCount === 0) {
    throw new Error(`${label} is missing the documented security TODO`);
  }
  if (exampleCount > 1) {
    throw new Error(`${label} duplicates the documented security TODO ${exampleCount} times`);
  }
  const stubCount = occurrenceCount(stub, DOCUMENTED_SECURITY_TODO);
  if (stubCount !== exampleCount) {
    throw new Error(`${label} has a documented security TODO outside its handler example`);
  }
}

function requireBodyReadBeforeSecurityTodo(example: string, label: string): void {
  const lines = example.split("\n");
  const bodyRead = lines.indexOf("//   const body = await req.text();");
  if (bodyRead < 0) {
    throw new Error(`${label} is missing the request body read line`);
  }
  const reminder = lines.findIndex((line) =>
    line.startsWith(`//   // ${DOCUMENTED_SECURITY_TODO}`),
  );
  if (reminder < 0) {
    throw new Error(`${label} is missing the documented security TODO`);
  }
  if (reminder <= bodyRead) {
    throw new Error(`${label} reads the request body after the documented security TODO`);
  }
}

function referencedWebhookProviders(markdown: string): string[] {
  const section = markdown.split("\n## Webhook examples\n")[1]?.split("\n## ")[0];
  if (!section) throw new Error("The wiring guide is missing its webhook examples section");
  const providers = [...section.matchAll(/^\|\s*([a-z][a-z0-9-]*)\s*\|/gm)].map(
    (match) => match[1],
  );
  if (providers.length === 0) throw new Error("The wiring guide references no webhook examples");
  return providers;
}

function documentedStripeExample(markdown: string): string {
  const example = markdown.match(/```ts\n(\/\/ export async function [\s\S]*?)\n```/)?.[1];
  if (!example) throw new Error("The wiring guide is missing its documented Stripe example");
  return example;
}

describe("Phantom wire security TODO", () => {
  it("uses the security TODO documented in the wiring guide", () => {
    expect(DOCUMENTED_SECURITY_TODO).toBe(
      "TODO(security): signature verification is NOT implemented here.",
    );
  });

  it("keeps the documented Stripe example's security TODO exactly once", () => {
    requireExactlyOneSecurityTodo(
      documentedStripeExample(wiringGuide),
      "documented stripe example",
    );
  });

  it("keeps the documented Stripe example's body read before the verification reminder", () => {
    requireBodyReadBeforeSecurityTodo(
      documentedStripeExample(wiringGuide),
      "documented stripe example",
    );
  });

  it("rejects mapped examples that omit the body read, omit the security TODO, or reverse their order", () => {
    const documented = documentedStripeExample(wiringGuide);
    const bodyReadLine = "//   const body = await req.text();";
    const reminderLine = documented
      .split("\n")
      .find((line) => line.startsWith(`//   // ${DOCUMENTED_SECURITY_TODO}`));

    expect(() =>
      requireBodyReadBeforeSecurityTodo(
        documented.replace(`${bodyReadLine}\n`, ""),
        "mapped example without body read",
      ),
    ).toThrow("mapped example without body read is missing the request body read line");

    expect(reminderLine).toBeDefined();
    if (!reminderLine) throw new Error("Missing documented security TODO line");

    expect(() =>
      requireBodyReadBeforeSecurityTodo(
        documented.replace(`${reminderLine}\n`, ""),
        "mapped example without security TODO",
      ),
    ).toThrow("mapped example without security TODO is missing the documented security TODO");

    expect(() =>
      requireBodyReadBeforeSecurityTodo(
        documented.replace(
          `${bodyReadLine}\n${reminderLine}`,
          `${reminderLine}\n${bodyReadLine}`,
        ),
        "mapped example with reversed order",
      ),
    ).toThrow("mapped example with reversed order reads the request body after the documented security TODO");
  });

  it("covers exactly the webhook examples referenced by the wiring guide", () => {
    expect(referencedWebhookProviders(wiringGuide).sort()).toEqual([...WEBHOOK_PROVIDERS].sort());
  });

  it.each(referencedWebhookProviders(wiringGuide).sort())(
    "keeps the documented security TODO exactly once in the referenced %s example",
    (provider) => {
      requireExactlyOneSecurityTodo(webhookStubFor(provider), `${provider} generated example`);
    },
  );

  it.each(referencedWebhookProviders(wiringGuide).sort())(
    "places the verification reminder between the body read and success response in the referenced %s example",
    (provider) => {
      const example = commentedExampleFor(
        webhookStubFor(provider),
        `${provider} generated example`,
      );
      const lines = example.split("\n");
      const bodyRead = lines.indexOf("//   const body = await req.text();");
      const reminder = lines.findIndex((line) =>
        line.startsWith(`//   // ${DOCUMENTED_SECURITY_TODO}`),
      );
      expect(bodyRead).toBeGreaterThanOrEqual(0);
      expect(reminder).toBeGreaterThan(bodyRead);
      const instructions = [
        "//   // Verify over the exact raw body bytes with the webhook secret",
        `//   // (\`phantom reveal ${provider.toUpperCase()}_WEBHOOK_SECRET\`) and compare in`,
        "//   // constant time; reject missing or invalid signatures, and only then",
        "//   // parse, trust, or act on the body.",
      ];
      const instructionsStart = lines.indexOf(instructions[0], reminder + 1);
      expect(instructionsStart).toBeGreaterThan(reminder);
      expect(lines.slice(instructionsStart, instructionsStart + instructions.length)).toEqual(
        instructions,
      );
      const successResponse = lines.indexOf('//   return new Response("ok", { status: 200 });');
      expect(successResponse).toBeGreaterThan(instructionsStart + instructions.length - 1);
    },
  );

  it("rejects a referenced example whose documented security TODO is missing", () => {
    const missing = webhookStubFor("stripe").replace(DOCUMENTED_SECURITY_TODO, "");
    expect(occurrenceCount(missing, DOCUMENTED_SECURITY_TODO)).toBe(0);
    expect(() => requireExactlyOneSecurityTodo(missing, "stripe generated example")).toThrow(
      "stripe generated example is missing the documented security TODO",
    );
  });

  it("rejects a referenced example whose documented security TODO is duplicated", () => {
    const duplicated = webhookStubFor("stripe").replace(
      DOCUMENTED_SECURITY_TODO,
      `${DOCUMENTED_SECURITY_TODO}\n//   // ${DOCUMENTED_SECURITY_TODO}`,
    );
    expect(occurrenceCount(duplicated, DOCUMENTED_SECURITY_TODO)).toBe(2);
    expect(() => requireExactlyOneSecurityTodo(duplicated, "stripe generated example")).toThrow(
      "stripe generated example duplicates the documented security TODO 2 times",
    );
  });

  it("rejects a copy of the documented security TODO outside the handler example", () => {
    const outside = webhookStubFor("stripe").replace(
      "// export async function",
      `// ${DOCUMENTED_SECURITY_TODO}\n// export async function`,
    );
    expect(occurrenceCount(outside, DOCUMENTED_SECURITY_TODO)).toBe(2);
    expect(() => requireExactlyOneSecurityTodo(outside, "stripe generated example")).toThrow(
      "stripe generated example has a documented security TODO outside its handler example",
    );
  });
});
