import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { webhookStubFor } from "../packages/core/src/ai/phantom-wire.js";

test("the trust guide identifies the verification reminder as guidance, not verification", () => {
  const doc = readFileSync(new URL("../docs/phantom-wire-example-trust.md", import.meta.url), "utf8").replace(
    /\s+/g,
    " ",
  );
  expect(doc).toContain("verification reminder is guidance for the handler author; it does not implement signature verification");
  expect(doc).toContain("A signature header alone does not authenticate a request");
  expect(doc).toContain("Before deploying a handler or trusting its body, implement and test the provider's signature verification");

  const example = webhookStubFor("stripe");
  expect(example).toContain("TODO(security): signature verification is NOT implemented here.");
  expect(example.split("\n").every((line) => line === "" || line.startsWith("//"))).toBe(true);
});
