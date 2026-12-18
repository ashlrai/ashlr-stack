import { describe, expect, it } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { WEBHOOK_PROVIDERS, webhookStubFor } from "../packages/core/src/ai/phantom-wire.ts";

const sourceMapUrl = new URL("../docs/phantom-wire-example-source-map.md", import.meta.url);
const wiringGuide = readFileSync(
  new URL("../docs/phantom-wiring-status.md", import.meta.url),
  "utf8",
);
const COMMENTED_HANDLER_PATTERN = /^\/\/ export async function [\s\S]*?^\/\/ \}$/m;

function localMarkdownLinks(markdown: string): string[] {
  return [...markdown.matchAll(/(?<!!)(?<!`)\[[^\]\n]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)]
    .map((match) => match[1])
    .filter((href) => !/^(?:[a-z][a-z\d+.-]*:|[/#?])/i.test(href));
}

function requireLocalSourceFiles(markdown: string): void {
  const links = [...markdown.matchAll(/\[`[^`\n]+`\]\(([^)\n]+)\)/g)];
  if (links.length === 0) throw new Error("The source map references no source files");
  for (const [, destination] of links) {
    const target = new URL(destination, sourceMapUrl);
    if (target.protocol !== "file:" || !statSync(target, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`The source map references a missing local source file: ${destination}`);
    }
  }
}

function requireEveryLocalMarkdownTargetResolves(markdown: string): void {
  const links = localMarkdownLinks(markdown);
  if (links.length === 0) throw new Error("The source map contains no local Markdown file targets");
  for (const destination of links) {
    const target = new URL(destination, sourceMapUrl);
    if (target.protocol !== "file:" || !statSync(target, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`The source map references a missing local Markdown file target: ${destination}`);
    }
  }
}

function documentedSecurityTodo(markdown: string): string {
  const todo = markdown.match(/TODO\(security\): [^\n.]+\./)?.[0];
  if (!todo) throw new Error("The wiring guide does not document a security TODO");
  return todo;
}

const DOCUMENTED_SECURITY_TODO = documentedSecurityTodo(wiringGuide);

function occurrenceCount(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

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

describe("Phantom wire example source map", () => {
  it("resolves every local Markdown file target from the document directory", () => {
    requireEveryLocalMarkdownTargetResolves(readFileSync(sourceMapUrl, "utf8"));
  });

  it("links to existing local source files", () => {
    requireLocalSourceFiles(readFileSync(sourceMapUrl, "utf8"));
  });

  it("rejects a missing local Markdown file target even when the source map has valid links", () => {
    const missing = "./missing-phantom-wire-source-map-fixture.md#webhook-examples";
    const markdown = [
      "[Wiring guide](phantom-wiring-status.md#webhook-examples)",
      `[Missing guide](${missing})`,
      "[External](https://example.invalid/help)",
      "[Same page](#phantom-wire-example-source-map)",
    ].join("\n");
    expect(() => requireEveryLocalMarkdownTargetResolves(markdown)).toThrow(
      `The source map references a missing local Markdown file target: ${missing}`,
    );
  });

  it("rejects a missing source path even when other source links exist", () => {
    const missing = "../packages/core/src/ai/nonexistent-phantom-wire-example.ts#L111";
    const markdown = [
      "- [`writeWebhookStub`](../packages/core/src/ai/phantom-wire.ts#L111)",
      `- [\`missing\`](${missing})`,
    ].join("\n");
    expect(() => requireLocalSourceFiles(markdown)).toThrow(
      `The source map references a missing local source file: ${missing}`,
    );
  });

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
