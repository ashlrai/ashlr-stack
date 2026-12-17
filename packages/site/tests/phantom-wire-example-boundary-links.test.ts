import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { marked } from "marked";

const docs = new URL("../../../docs/", import.meta.url);

function relativeFileLinks(markdown: string): string[] {
  const destinations: string[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === "link" && token.href && !/^(?:[a-z][a-z\d+.-]*:|[/#?])/i.test(token.href)) {
      destinations.push(token.href);
    }
  });
  return destinations;
}

function missingFileTargets(destinations: string[], document: URL): string[] {
  return destinations.filter(
    (target) => !statSync(new URL(target, document), { throwIfNoEntry: false })?.isFile(),
  );
}

test.each(["phantom-wiring-status.md", "phantom-wire-example-source-map.md"])(
  "relative file links in %s resolve from the document",
  (filename) => {
    const document = new URL(filename, docs);
    const destinations = relativeFileLinks(readFileSync(document, "utf8"));
    expect(destinations.length).toBeGreaterThan(0);
    expect(missingFileTargets(destinations, document)).toEqual([]);
  },
);

test("reports the missing relative file target in a Markdown fixture", () => {
  const missing = "./missing-phantom-wire-example-fixture.md";
  const markdown = [
    "[Wiring guide](./phantom-wiring-status.md#webhook-examples)",
    "[Missing example][missing]",
    "[External](https://example.invalid/help)",
    "[Same page](#webhook-examples)",
    "",
    `[missing]: ${missing}`,
  ].join("\n");
  const destinations = relativeFileLinks(markdown);
  expect(missingFileTargets(destinations, new URL("fixture.md", docs))).toEqual([missing]);
});
