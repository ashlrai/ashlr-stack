import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { type Harness, readVault, setupFakePhantom } from "../../../core/src/__tests__/_harness.ts";
import { loginCommand } from "../commands/login.ts";
import { loadClack } from "../ui.ts";

/**
 * `stack login <provider>` in a terminal asks for the credential through the
 * CLI's masked @clack password field, the same one `stack add` uses. Before
 * this was wired, login fell back to core's raw stdin read, which echoed the
 * pasted key on screen.
 */

const clack = loadClack();
let h: Harness;
let realFetch: typeof fetch;
let realCwd: string;
let ttyDescriptor: PropertyDescriptor | undefined;
const restores: Array<{ mockRestore(): void }> = [];
const outros: string[] = [];

beforeEach(() => {
  h = setupFakePhantom({}, { initialized: true });
  realFetch = globalThis.fetch;
  realCwd = process.cwd();
  process.chdir(h.dir);
  ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  outros.length = 0;
  restores.push(
    spyOn(clack, "intro").mockImplementation(() => {}),
    spyOn(clack, "outro").mockImplementation((msg?: string) => {
      outros.push(String(msg));
    }),
    spyOn(console, "log").mockImplementation(() => {}),
  );
});

afterEach(() => {
  for (const r of restores.splice(0)) r.mockRestore();
  if (ttyDescriptor) Object.defineProperty(process.stdout, "isTTY", ttyDescriptor);
  else Reflect.deleteProperty(process.stdout, "isTTY");
  globalThis.fetch = realFetch;
  process.chdir(realCwd);
  h.cleanup();
});

describe("stack login in a terminal", () => {
  test("asks through the masked password prompt, verifies and stores the key", async () => {
    const asked: string[] = [];
    restores.push(
      spyOn(clack, "password").mockImplementation(async (opts: { message: string }) => {
        asked.push(opts.message);
        return "sk-login-test-123";
      }),
      spyOn(clack, "text").mockImplementation(async () => {
        throw new Error("a credential must never use a visible text prompt");
      }),
    );
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ data: [{ id: "gpt" }] }), {
        status: 200,
      })) as unknown as typeof fetch;

    await loginCommand.run?.({ args: { service: "openai" } } as never);

    expect(asked).toEqual(["Paste your OpenAI API key"]);
    expect((await readVault(h.dir)).OPENAI_API_KEY).toBe("sk-login-test-123");
    expect(outros.join("\n")).toContain("OpenAI: signed in.");
  });
});
