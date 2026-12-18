import { describe, expect, it } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { WEBHOOK_PROVIDERS, webhookStubFor } from "../packages/core/src/ai/phantom-wire.ts";
import { extractMarkdownLinks, stripMarkdownCode } from "./repo-hygiene.ts";

const sourceMapUrl = new URL("../docs/phantom-wire-example-source-map.md", import.meta.url);
const wiringGuide = readFileSync(
  new URL("../docs/phantom-wiring-status.md", import.meta.url),
  "utf8",
);
const COMMENTED_HANDLER_PATTERN = /^\/\/ export async function [\s\S]*?^\/\/ \}$/m;

function localMarkdownLinks(markdown: string): string[] {
  const stripped = stripMarkdownCode(markdown);
  const links = extractMarkdownLinks(stripped);
  const referenceDefinitions = new Map<string, string>();

  for (const match of stripped.matchAll(/^\[([^\]]+)\]:\s*(\S+)$/gm)) {
    referenceDefinitions.set(match[1]!.trim().toLowerCase(), match[2]!);
  }

  for (const match of stripped.matchAll(/\[[^\]]+\]\[([^\]]+)\]/g)) {
    const target = referenceDefinitions.get(match[1]!.trim().toLowerCase());
    if (target) links.push(target);
  }

  return links.filter((target) => !/^(?:[/\\?])/i.test(target));
}

function lineFragmentResolves(source: string, fragment: string): boolean {
  const match = /^L(\d+)(?:-L?(\d+))?$/.exec(fragment);
  if (!match) return false;
  const start = Number(match[1]);
  const end = Number(match[2] ?? match[1]);
  const lines = source.split(/\r\n?|\n/);
  // A terminating newline does not create another source line.
  if (lines.at(-1) === "") lines.pop();
  return start >= 1 && start <= end && end <= lines.length;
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
    const fragment = decodeURIComponent(target.hash.slice(1));
    if (fragment.startsWith("L") && !lineFragmentResolves(readFileSync(target, "utf8"), fragment)) {
      throw new Error(`The source map references an invalid source line fragment: ${destination}`);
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

describe("Phantom wire example source map", () => {
  it("resolves every local Markdown file target and source line fragment from the document directory", () => {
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

  it("checks line fragments on prose and reference links while ignoring code examples and external URLs", () => {
    const source = "../packages/core/src/ai/phantom-wire.ts";
    const markdown = [
      `[Source lines](${source}#L1-L2)`,
      "[Wiring guide](phantom-wiring-status.md#webhook-examples)",
      "[External](https://example.invalid/source.ts#L999999)",
      "`[Code example](missing.ts#L999999)`",
      "```md\n[Code example](missing.ts#L999999)\n```",
      "[Referenced source][source]",
      "",
      `[source]: ${source}#L1`,
    ].join("\n");
    expect(localMarkdownLinks(markdown)).toEqual([
      `${source}#L1-L2`,
      "phantom-wiring-status.md#webhook-examples",
      `${source}#L1`,
    ]);
    expect(() => requireEveryLocalMarkdownTargetResolves(markdown)).not.toThrow();

    for (const fragment of ["L0", "L999999", "L1-L999999", "L2-L1"]) {
      const destination = `${source}#${fragment}`;
      const broken = markdown.replace(`[source]: ${source}#L1`, `[source]: ${destination}`);
      expect(() => requireEveryLocalMarkdownTargetResolves(broken)).toThrow(
        `The source map references an invalid source line fragment: ${destination}`,
      );
    }
  });

  it.each(["first\nsecond", "first\nsecond\n", "first\r\nsecond\r\n"])(
    "counts source lines without a phantom line after a terminating newline (%j)",
    (source) => {
      expect(lineFragmentResolves(source, "L1")).toBe(true);
      expect(lineFragmentResolves(source, "L2")).toBe(true);
      expect(lineFragmentResolves(source, "L1-L2")).toBe(true);
      expect(lineFragmentResolves(source, "L3")).toBe(false);
      expect(lineFragmentResolves(source, "L1-L3")).toBe(false);
      expect(lineFragmentResolves(source, "L-1")).toBe(false);
    },
  );

  it("rejects a line fragment into an empty file", () => {
    expect(lineFragmentResolves("", "L1")).toBe(false);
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
