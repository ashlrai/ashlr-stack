import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { loadClack, spinnerBridge } from "../ui.ts";

// ui.ts loads @clack/prompts lazily via require(), which Bun keeps separate from
// an ESM import of the same package, so spy on the instance the CLI really uses.
const clack = loadClack();

/**
 * `stack add` runs the core pipeline under a spinner and hands it these two
 * callbacks. The contract users depend on: every log line and every credential
 * prompt happens with the spinner stopped, and the spinner comes back with the
 * same label afterwards. If the spinner kept repainting over a prompt, the
 * terminal looked hung while it waited on stdin.
 */

type Event = string;
let events: Event[];
const restores: Array<{ mockRestore(): void }> = [];

function fakeSpinner(): Parameters<typeof spinnerBridge>[0] {
  return {
    start: (label?: string) => {
      events.push(`spinner.start(${label ?? ""})`);
    },
    stop: (msg?: string) => {
      events.push(`spinner.stop(${msg ?? ""})`);
    },
    message: () => {},
  } as Parameters<typeof spinnerBridge>[0];
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI colors
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

beforeEach(() => {
  events = [];
  restores.push(
    spyOn(clack.log, "message").mockImplementation((msg?: string) => {
      events.push(`log(${plain(String(msg))})`);
    }),
    spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      events.push(`console(${plain(args.map(String).join(" "))})`);
    }),
  );
});

afterEach(() => {
  for (const r of restores.splice(0)) r.mockRestore();
});

describe("spinnerBridge.log", () => {
  test("stops the spinner, prints the line, then resumes with the same label", () => {
    const bridge = spinnerBridge(fakeSpinner(), "Adding supabase…");
    bridge.log({ level: "info", msg: "creating project" });
    expect(events).toEqual([
      "spinner.stop()",
      "log(› creating project)",
      "spinner.start(Adding supabase…)",
    ]);
  });

  test("marks each level so warnings and errors stand out", () => {
    const bridge = spinnerBridge(fakeSpinner(), "x");
    bridge.log({ level: "info", msg: "i" });
    bridge.log({ level: "warn", msg: "w" });
    bridge.log({ level: "error", msg: "e" });
    expect(events.filter((e) => e.startsWith("log("))).toEqual([
      "log(› i)",
      "log(⚠ w)",
      "log(✗ e)",
    ]);
  });
});

describe("spinnerBridge.prompt", () => {
  test("a secret prompt is masked, shown with the spinner stopped, and returns the value", async () => {
    restores.push(
      spyOn(clack, "password").mockImplementation(async (opts: { message: string }) => {
        events.push(`password(${opts.message})`);
        return "sk-test";
      }),
      spyOn(clack, "text").mockImplementation(async () => {
        events.push("text");
        return "wrong";
      }),
    );
    const bridge = spinnerBridge(fakeSpinner(), "Adding openai…");
    const value = await bridge.prompt({
      message: "Paste your OpenAI API key",
      howTo: "Create one at https://platform.openai.com/api-keys",
    });
    expect(value).toBe("sk-test");
    expect(events).toEqual([
      "spinner.stop()",
      "console(  Create one at https://platform.openai.com/api-keys)",
      "password(Paste your OpenAI API key)",
      "spinner.start(Adding openai…)",
    ]);
  });

  test("secret: false uses a visible text prompt and skips the how-to when absent", async () => {
    restores.push(
      spyOn(clack, "password").mockImplementation(async () => {
        events.push("password");
        return "wrong";
      }),
      spyOn(clack, "text").mockImplementation(async (opts: { message: string }) => {
        events.push(`text(${opts.message})`);
        return "us-east-1";
      }),
    );
    const bridge = spinnerBridge(fakeSpinner(), "Adding neon…");
    expect(await bridge.prompt({ message: "Region", secret: false })).toBe("us-east-1");
    expect(events).toEqual(["spinner.stop()", "text(Region)", "spinner.start(Adding neon…)"]);
  });

  test("a cancelled prompt (Ctrl-C) returns an empty string, not the cancel symbol", async () => {
    restores.push(
      spyOn(clack, "password").mockImplementation(
        async () => Symbol.for("clack:cancel") as unknown as string,
      ),
      spyOn(clack, "isCancel").mockImplementation(
        (v: unknown): v is symbol => v === Symbol.for("clack:cancel"),
      ),
    );
    const bridge = spinnerBridge(fakeSpinner(), "Adding openai…");
    const value = await bridge.prompt({ message: "Paste your key" });
    expect(value).toBe("");
    expect(events.at(-1)).toBe("spinner.start(Adding openai…)");
  });
});

describe("outroError", () => {
  test("prints the message and exits 1 even when nothing else is pending", () => {
    const uiUrl = new URL("../ui.ts", import.meta.url).href;
    const r = spawnSync(
      process.execPath,
      [
        "--eval",
        `const { outroError } = await import(${JSON.stringify(uiUrl)});
         outroError("could not reach Supabase");
         console.log("UNREACHABLE");`,
      ],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "",
          HOME: process.env.HOME ?? "",
          NO_COLOR: "1",
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        },
        timeout: 20_000,
      },
    );
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain("could not reach Supabase");
    expect(r.stdout).not.toContain("UNREACHABLE");
  }, 25_000);
});
