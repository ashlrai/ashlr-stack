import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { marked } from "marked";

const document = new URL("../../../docs/phantom-wire-example-boundary.md", import.meta.url);

test("relative file links in the Phantom wire example boundary resolve from the document", () => {
  const destinations: string[] = [];
  marked.walkTokens(marked.lexer(readFileSync(document, "utf8")), (token) => {
    if (token.type === "link" && token.href && !/^(?:[a-z][a-z\d+.-]*:|[/#?])/i.test(token.href)) {
      destinations.push(token.href);
    }
  });

  expect(destinations.length).toBeGreaterThan(0);
  const broken = destinations.filter(
    (target) => !statSync(new URL(target, document), { throwIfNoEntry: false })?.isFile(),
  );
  expect(broken).toEqual([]);
});
