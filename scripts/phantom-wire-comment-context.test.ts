import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { setupFakePhantom } from "../packages/core/src/__tests__/_harness.ts";
import {
  WEBHOOK_PROVIDERS,
  webhookStubFor,
  wirePhantomForRecipe,
} from "../packages/core/src/ai/phantom-wire.ts";

setDefaultTimeout(30_000);

const SECURITY_TODO = "TODO(security): signature verification is NOT implemented here.";
const COMMENTED_HANDLER_PATTERN = /^\/\/ export async function [\s\S]*?^\/\/ \}$/gm;

interface CommentedHandler {
  text: string;
  start: number;
  end: number;
}

function commentedHandlers(stub: string): CommentedHandler[] {
  return [...stub.matchAll(COMMENTED_HANDLER_PATTERN)].map((match) => {
    if (match.index === undefined) throw new Error("Missing handler match offset");
    return { text: match[0], start: match.index, end: match.index + match[0].length };
  });
}

function occurrenceOffsets(text: string, needle: string): number[] {
  const offsets: number[] = [];
  let offset = text.indexOf(needle);
  while (offset !== -1) {
    offsets.push(offset);
    offset = text.indexOf(needle, offset + needle.length);
  }
  return offsets;
}

function securityTodoCountsByHandler(stub: string): number[] {
  return commentedHandlers(stub).map(({ text }) => occurrenceOffsets(text, SECURITY_TODO).length);
}

function todoInsideEveryCommentedHandler(stub: string): boolean {
  const handlers = commentedHandlers(stub);
  if (handlers.length === 0) return false;
  if (!securityTodoCountsByHandler(stub).every((count) => count === 1)) return false;
  return occurrenceOffsets(stub, SECURITY_TODO).every((todo) =>
    handlers.some(({ start, end }) => todo >= start && todo < end),
  );
}

describe("Phantom wire verification comment context", () => {
  it("keeps the security TODO inside every generated handler's commented example", async () => {
    const providers = [...WEBHOOK_PROVIDERS];
    const harness = setupFakePhantom();
    try {
      const result = await wirePhantomForRecipe(
        {
          id: "comment-context",
          query: "",
          createdAt: "",
          providers: providers.map((name) => ({ name })),
        },
        { cwd: harness.dir },
      );
      expect(result.webhooks).toHaveLength(providers.length);

      for (const path of result.webhooks) {
        const stub = readFileSync(path, "utf8");
        expect(stub.split("\n").every((line) => !line || line.startsWith("//"))).toBe(true);

        const handlers = commentedHandlers(stub);
        expect(handlers.length).toBeGreaterThan(0);

        const todos = occurrenceOffsets(stub, SECURITY_TODO);
        expect(todos).toHaveLength(handlers.length);
        expect(securityTodoCountsByHandler(stub)).toEqual(handlers.map(() => 1));
        for (const handler of handlers) {
          expect(handler.text.split("\n").every((line) => line.startsWith("//"))).toBe(true);

          const handlerTodos = occurrenceOffsets(handler.text, SECURITY_TODO);
          expect(handlerTodos).toHaveLength(1);
          expect(todos).toContain(handler.start + handlerTodos[0]!);

          // Activating the example removes only its outer comment layer; the
          // security TODO itself must remain an inner comment in the handler.
          const activated = handler.text.replace(/^\/\/ ?/gm, "");
          expect(activated).toContain(`  // ${SECURITY_TODO}`);

          const lines = activated.split("\n");
          const reminderStart = lines.findIndex((line) => line.startsWith(`  // ${SECURITY_TODO}`));
          const reminderEnd = lines.indexOf("  // parse, trust, or act on the body.");
          const placeholderResponse = lines.indexOf('  return new Response("ok", { status: 200 });');
          expect(reminderStart).toBeGreaterThanOrEqual(0);
          expect(reminderEnd).toBeGreaterThan(reminderStart);
          expect(placeholderResponse).toBeGreaterThan(reminderEnd);
        }
        expect(todoInsideEveryCommentedHandler(stub)).toBe(true);
      }
    } finally {
      harness.cleanup();
    }
  });

  it("detects the security TODO when it moves outside a commented handler", () => {
    const generated = webhookStubFor("stripe");
    expect(todoInsideEveryCommentedHandler(generated)).toBe(true);

    const outside = generated
      .replace(SECURITY_TODO, "")
      .replace(
        "// export async function",
        `// ${SECURITY_TODO}\n// export async function`,
      );
    expect(occurrenceOffsets(outside, SECURITY_TODO)).toHaveLength(1);
    expect(todoInsideEveryCommentedHandler(outside)).toBe(false);
  });

  it("counts the exact reminder within each handler separately", () => {
    const stripe = webhookStubFor("stripe");
    const github = webhookStubFor("github");
    const combined = `${stripe}\n${github}`;
    expect(securityTodoCountsByHandler(combined)).toEqual([1, 1]);
    expect(todoInsideEveryCommentedHandler(combined)).toBe(true);

    const duplicated = `${stripe.replace(SECURITY_TODO, `${SECURITY_TODO} ${SECURITY_TODO}`)}\n${github}`;
    expect(securityTodoCountsByHandler(duplicated)).toEqual([2, 1]);
    expect(todoInsideEveryCommentedHandler(duplicated)).toBe(false);

    const uneven = `${stripe.replace(SECURITY_TODO, `${SECURITY_TODO} ${SECURITY_TODO}`)}\n${github.replace(SECURITY_TODO, "")}`;
    expect(occurrenceOffsets(uneven, SECURITY_TODO)).toHaveLength(2);
    expect(securityTodoCountsByHandler(uneven)).toEqual([2, 0]);
    expect(todoInsideEveryCommentedHandler(uneven)).toBe(false);
  });
});
