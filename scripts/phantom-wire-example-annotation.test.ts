import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const doc = readFileSync(
  new URL("../docs/phantom-wire-example-annotation.md", import.meta.url),
  "utf8",
).replace(/\s+/g, " ");

test("annotation identifies the example as commented out and verification as a follow-up", () => {
  expect(doc).toContain("The generated webhook example is entirely commented out");
  expect(doc).toContain("Signature verification is not implemented; it is a follow-up");
  expect(doc).toContain("must be completed before deploying a handler or trusting a request body");
});
