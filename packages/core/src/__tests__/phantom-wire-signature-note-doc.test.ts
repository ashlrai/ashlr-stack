import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const docPath = fileURLToPath(
  new URL("../../../../docs/phantom-wire-signature-note.md", import.meta.url),
);
const doc = readFileSync(docPath, "utf-8");

function relativeMarkdownTargets(markdown: string): string[] {
  return [...markdown.matchAll(/\]\(([^)]+)\)/g)]
    .map((match) => match[1] as string)
    .filter((href) => href.endsWith(".md") || href.includes(".md#"))
    .filter((href) => !/^(?:[a-z]+:|#)/i.test(href));
}

function unclosedFenceLine(markdown: string): number | undefined {
  let fence: { marker: string; line: number } | undefined;
  for (const [index, line] of markdown.split(/\r?\n/).entries()) {
    const delimiter = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!delimiter) continue;

    const [, marker, suffix] = delimiter;
    if (fence) {
      if (marker[0] === fence.marker[0] && marker.length >= fence.marker.length && !suffix.trim()) {
        fence = undefined;
      }
    } else if (marker[0] === "~" || !suffix.includes("`")) {
      fence = { marker, line: index + 1 };
    }
  }
  return fence?.line;
}

describe("docs/phantom-wire-signature-note.md", () => {
  it("closes every Markdown code fence", () => {
    const line = unclosedFenceLine(doc);
    expect(line, `Unclosed code fence at line ${line} in ${docPath}`).toBeUndefined();
  });

  it("accepts matching fences, including longer closers and literal markers inside code", () => {
    const markdown = [
      "Inline `code` and prose with ``` markers.",
      "```ts",
      "example",
      "```",
      "  ~~~text",
      "```",
      " ~~~~  ",
      "````md",
      "```",
      "````",
    ].join("\r\n");
    expect(unclosedFenceLine(markdown)).toBeUndefined();
  });

  it.each([
    "```ts\nexample",
    "~~~text\nexample\n```",
    "````md\nexample\n```",
    "```ts\nexample\n```ts",
  ])("reports an opening fence without a matching closer (%j)", (markdown) => {
    expect(unclosedFenceLine(`# Example\n\n${markdown}`)).toBe(3);
  });

  it("resolves every relative Markdown file target locally", () => {
    const targets = relativeMarkdownTargets(doc);

    expect(targets).toEqual(["phantom-wiring-status.md#webhook-examples"]);

    for (const href of targets) {
      const path = href.split("#")[0] as string;
      const target = resolve(dirname(docPath), path);
      expect(
        existsSync(target),
        `${href} does not resolve from ${relative(process.cwd(), docPath)}`,
      ).toBe(true);
    }
  });
});
