import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { setupFakePhantom } from "../packages/core/src/__tests__/_harness.ts";
import { wirePhantomForRecipe } from "../packages/core/src/ai/phantom-wire.ts";

const REVIEW_DOC_URL = new URL("../docs/phantom-wire-example-review.md", import.meta.url);
const QUOTED_TODO_PATTERN = /^> `(TODO\(security\): .+?\.)`$/m;
const QUOTED_TODO_PATTERN_GLOBAL = /^> `(TODO\(security\): .+?\.)`$/gm;
const GENERATED_TODO_LINE_PATTERN = /^\/\/   \/\/ (TODO\(security\): .*?)$/m;

function quotedTodoFromReviewDoc(markdown: string): string {
  const todo = markdown.match(QUOTED_TODO_PATTERN)?.[1];
  expect(todo).toBeDefined();
  if (!todo) throw new Error("Missing quoted security TODO in phantom-wire example review");
  expect([...markdown.matchAll(QUOTED_TODO_PATTERN_GLOBAL)]).toHaveLength(1);
  return todo;
}

function generatedTodoFromStub(stub: string): string {
  const firstLine = stub.match(GENERATED_TODO_LINE_PATTERN)?.[1];
  expect(firstLine).toBeDefined();
  if (!firstLine) throw new Error("Missing generated security TODO in webhook stub example");
  expect(stub.split("\n").filter((line) => line.startsWith("//   // TODO(security):"))).toHaveLength(1);
  return firstLine.replace(/\. The$/, ".");
}

test("Phantom wire verification question keeps the quoted TODO exactly aligned with the generated example", async () => {
  const quotedTodo = quotedTodoFromReviewDoc(readFileSync(REVIEW_DOC_URL, "utf8"));

  const harness = setupFakePhantom();
  try {
    const result = await wirePhantomForRecipe(
      {
        id: "verification-questions",
        query: "",
        createdAt: "",
        providers: [{ name: "stripe" }],
      },
      { cwd: harness.dir },
    );

    expect(result.webhooks).toHaveLength(1);
    const generatedTodo = generatedTodoFromStub(readFileSync(result.webhooks[0], "utf8"));
    expect(quotedTodo).toBe(generatedTodo);
  } finally {
    harness.cleanup();
  }
});
