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

describe("docs/phantom-wire-signature-note.md", () => {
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
