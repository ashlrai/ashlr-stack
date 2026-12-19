import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Return the opening line of an unterminated top-level Markdown fence.
function unclosedFenceLine(markdown: string): number | undefined {
  let opening: { marker: string; line: number } | undefined;

  for (const [index, line] of markdown.split(/\r?\n/).entries()) {
    const match = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!match) continue;
    const [, marker, suffix] = match;

    if (opening) {
      if (
        marker[0] === opening.marker[0] &&
        marker.length >= opening.marker.length &&
        /^[ \t]*$/.test(suffix)
      ) {
        opening = undefined;
      }
    } else if (marker[0] === "~" || !suffix.includes("`")) {
      opening = { marker, line: index + 1 };
    }
  }

  return opening?.line;
}

// The former phantom-wire-example-annotations.md was consolidated into the
// wiring guide. Check both the current annotation pointer and the actual example.
for (const path of ["docs/phantom-wire-example-annotation.md", "docs/phantom-wiring-status.md"]) {
  test(`${path} has a matching closing fence for every fenced block`, () => {
    const markdown = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    const line = unclosedFenceLine(markdown);
    expect(line, `${path}: unclosed fence opened on line ${line}`).toBeUndefined();
  });
}

test("accepts matching fences, longer closers and fence-like text inside code", () => {
  const markdown = [
    "An inline `example`.",
    "```text",
    "~~~",
    "```with text",
    "    ```",
    "  ````\t",
    "   ~~~~text",
    "~~~",
    "```",
    "~~~~~",
  ].join("\r\n");
  expect(unclosedFenceLine(markdown)).toBeUndefined();
});

test("reports the opening line when a closing fence is missing or invalid", () => {
  for (const closing of ["", "~~~", "```", "```` with text", "    ````"]) {
    const markdown = `# Example\n\n\`\`\`\`ts\nexample\n${closing}`;
    expect(unclosedFenceLine(markdown), `closing fence: ${JSON.stringify(closing)}`).toBe(3);
  }
  expect(unclosedFenceLine("```\nexample\n```\n~~~text\nexample")).toBe(4);
});
