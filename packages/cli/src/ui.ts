import { explainUnexpected } from "@ashlr/stack-core/errors";
import type { LogEvent, PromptRequest } from "@ashlr/stack-core/providers/_base";
import type * as Clack from "@clack/prompts";
import pc from "picocolors";
import { EXIT_CODES } from "./exit-codes.ts";
import { takeDebugFlag } from "./lib/option-args.ts";

export const colors = pc;

/** Detection-confidence marker for `stack scan` and `stack clone`: green high, yellow medium, dim low. */
export function confidenceDot(confidence: "high" | "medium" | "low"): string {
  if (confidence === "high") return pc.green("●");
  return confidence === "medium" ? pc.yellow("●") : pc.dim("●");
}

// @clack/prompts costs ~20 ms to evaluate and every command imports this file
// for `colors`, so load it on first use. `require` is synchronous under Bun and
// in the bundled build, which keeps the many sync `prompts.log.*` call sites.
let clack: typeof Clack | undefined;
/** The single @clack/prompts instance this CLI uses (tests spy on it). */
export function loadClack(): typeof Clack {
  clack ??= require("@clack/prompts") as typeof Clack;
  return clack;
}
const p = new Proxy({} as typeof Clack, {
  get: (_t, key) => loadClack()[key as keyof typeof Clack],
});

export function intro(message: string): void {
  p.intro(pc.bgMagenta(pc.white(` ${message} `)));
}

export function outro(message: string): void {
  p.outro(pc.green(message));
}

export function outroError(message: string): void {
  p.outro(pc.red(message));
  // Use exit(1) (not just exitCode) so the shell gets a real non-zero exit
  // even if something downstream (citty cleanup, a dangling handle) would
  // otherwise finish cleanly and swallow the exitCode. CI depends on this.
  process.exit(EXIT_CODES.ERROR);
}

/**
 * True when the user asked for stack traces: `--debug` before `--`, or
 * STACK_DEBUG set (any non-empty value, like runCli's boundary).
 */
export function debugRequested(
  env: NodeJS.ProcessEnv = process.env,
  argv: string[] = process.argv.slice(2),
): boolean {
  return Boolean(env.STACK_DEBUG) || takeDebugFlag(argv).debug;
}

/**
 * `outroError` for a caught error: the same one-line treatment the top-level
 * boundary gives (`explainUnexpected` turns raw fs/spawn/network errors into
 * what/why/fix), plus the stack trace under --debug/STACK_DEBUG before the
 * exit — a command's own catch used to drop both. `prefix` labels the step
 * that failed (e.g. "Auto-init failed").
 */
export function outroErrorFrom(err: unknown, prefix?: string): void {
  const explained = explainUnexpected(err);
  p.outro(pc.red(prefix ? `${prefix}: ${explained}` : explained));
  if (debugRequested() && err instanceof Error && err.stack) {
    process.stderr.write(`${err.stack}\n`);
  }
  process.exit(EXIT_CODES.ERROR);
}

export function logEvent(event: LogEvent): void {
  const prefix =
    event.level === "error" ? pc.red("✗") : event.level === "warn" ? pc.yellow("⚠") : pc.cyan("›");
  p.log.message(`${prefix} ${event.msg}`);
}

/**
 * True when stdout is a real terminal and we're not in CI. Animated output
 * (the @clack spinner's cursor-move/erase escapes) is only safe here; piped
 * output, CI logs, and MCP tool results must stay plain text.
 */
export function isInteractiveOutput(
  stdout: { isTTY?: boolean } = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return stdout.isTTY === true && !env.CI;
}

type Spinner = ReturnType<typeof Clack.spinner>;

/**
 * Drop-in for `p.spinner()`. On a TTY it is the @clack spinner; otherwise it
 * prints each `stop()` message as one plain line — no frames, no ANSI cursor
 * codes, no stdin blocking.
 */
export function spinner(): Spinner {
  if (isInteractiveOutput()) return p.spinner();
  return {
    start: () => {},
    message: () => {},
    stop: (msg = "", code = 0) => {
      if (!msg) return;
      if (code === 0) p.log.step(msg);
      else p.log.error(msg);
    },
  };
}

const LAZY_CLACK_KEYS = [
  "cancel",
  "confirm",
  "intro",
  "isCancel",
  "log",
  "multiselect",
  "note",
  "outro",
  "password",
  "select",
  "text",
] as const satisfies ReadonlyArray<keyof typeof Clack>;

/** @clack/prompts with a non-TTY-safe `spinner` — every command spins through this. */
export const prompts: typeof Clack = (() => {
  // A plain object (not a Proxy) so tests can `spyOn(prompts, "spinner")`.
  const out = { spinner } as typeof Clack;
  for (const key of LAZY_CLACK_KEYS) {
    Object.defineProperty(out, key, {
      get: () => p[key],
      enumerable: true,
      configurable: true,
    });
  }
  return out;
})();

/**
 * Bridge a running @clack spinner to the core pipeline's `log` + `prompt`
 * callbacks. Both pause the spinner before touching the terminal and resume it
 * after — without this, the spinner's repaint clobbers log lines and (worse)
 * the credential prompt, so `stack add` silently blocks on stdin and looks
 * hung. Pass the same `label` used in `spinner.start()` so it resumes cleanly.
 */
export function spinnerBridge(
  spinner: Spinner,
  label: string,
): {
  log: (event: LogEvent) => void;
  prompt: (req: PromptRequest) => Promise<string>;
} {
  return {
    log: (event) => {
      spinner.stop();
      logEvent(event);
      spinner.start(label);
    },
    prompt: async (req) => {
      spinner.stop();
      const value = await secretPrompt(req);
      spinner.start(label);
      return value;
    },
  };
}

/**
 * The CLI's credential prompt: a masked @clack password field (plain text only
 * when `secret: false`). A cancel reads as an empty paste. Every command that
 * builds an interactive `ProviderContext` must pass this as `prompt`; without
 * it core falls back to a raw stdin read that echoes the pasted key.
 */
export async function secretPrompt(req: PromptRequest): Promise<string> {
  if (req.howTo) console.log(`  ${pc.dim(req.howTo)}`);
  const value =
    req.secret === false
      ? await p.text({ message: req.message })
      : await p.password({ message: req.message });
  return p.isCancel(value) ? "" : value;
}
