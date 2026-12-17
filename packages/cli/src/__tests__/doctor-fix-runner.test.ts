import { describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultFixRunner, formatFixReport } from "../lib/doctor-fix.ts";
import { tmpDirs } from "./_cli.ts";

const newTmp = tmpDirs();
const posix = process.platform === "win32" ? describe.skip : describe;

/** A throwaway executable `name` in a fresh dir; returns an env whose PATH holds only that dir. */
function tool(name: string, body: string): Record<string, string> {
  const dir = newTmp("stack-fix-runner-");
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return { PATH: `${dir}:/bin:/usr/bin` };
}

posix("defaultFixRunner", () => {
  test("reports the exit code and stdout of a tool that ran", async () => {
    const env = tool("fixer", "echo hello; exit 0");
    expect(await defaultFixRunner("fixer", [], env, 5000)).toEqual({
      kind: "exited",
      code: 0,
      stdout: "hello\n",
    });
  });

  test("a non-zero exit is still `exited`, with its code", async () => {
    const env = tool("fixer", "echo nope; exit 2");
    expect(await defaultFixRunner("fixer", [], env, 5000)).toEqual({
      kind: "exited",
      code: 2,
      stdout: "nope\n",
    });
  });

  test("passes argv through without a shell", async () => {
    const env = tool("fixer", 'printf "%s|" "$@"');
    const r = await defaultFixRunner("fixer", ["a b", "$HOME", ";echo x"], env, 5000);
    expect(r).toEqual({ kind: "exited", code: 0, stdout: "a b|$HOME|;echo x|" });
  });

  test("a command that is not on PATH is `missing`", async () => {
    const env = tool("other", "exit 0");
    expect(await defaultFixRunner("no-such-tool", [], env, 5000)).toEqual({ kind: "missing" });
  });

  test("a relative PATH entry never resolves a binary from the cwd", async () => {
    const env = tool("fixer", "exit 0");
    expect(await defaultFixRunner("fixer", [], { PATH: "." }, 5000)).toEqual({ kind: "missing" });
    expect(env.PATH).toContain("/");
  });

  test("a command containing a path separator is refused unless absolute", async () => {
    const env = tool("fixer", "exit 0");
    expect(await defaultFixRunner("./fixer", [], env, 5000)).toEqual({ kind: "missing" });
  });

  test("a tool that outlives the timeout is killed and reported as `timeout`", async () => {
    const env = tool("fixer", "exec sleep 30");
    const started = Date.now();
    expect(await defaultFixRunner("fixer", [], env, 100)).toEqual({ kind: "timeout" });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("runs with exactly the env it is given", async () => {
    const env = { ...tool("fixer", 'echo "${SECRET_TOKEN:-unset}"'), EXTRA: "1" };
    process.env.SECRET_TOKEN = "should-not-leak";
    try {
      const r = await defaultFixRunner("fixer", [], env, 5000);
      expect(r).toEqual({ kind: "exited", code: 0, stdout: "unset\n" });
    } finally {
      Reflect.deleteProperty(process.env, "SECRET_TOKEN");
    }
  });

  test("captured stdout is capped so a chatty tool cannot exhaust memory", async () => {
    const env = tool("fixer", "yes x | head -c 2000000");
    const r = await defaultFixRunner("fixer", [], env, 10000);
    expect(r.kind).toBe("exited");
    if (r.kind === "exited") expect(r.stdout.length).toBeLessThanOrEqual(256 * 1024);
  });
});

describe("formatFixReport", () => {
  const base = { capability: "doctor-fix", preview: null };

  test("preview lists each tool and names the exact apply command for the ready ones", () => {
    const lines = formatFixReport({
      mode: "preview",
      stopped_at: null,
      tools: [
        {
          ...base,
          tool: "locus",
          command: "locus doctor --fix --dry-run",
          outcome: "previewed",
          preview: "2 fixes",
        },
        {
          tool: "lexicon",
          capability: null,
          command: "lexicon doctor",
          preview: null,
          outcome: "missing",
          detail: "not installed",
        },
      ],
    });
    expect(lines[0]).toBe("  locus  locus doctor --fix --dry-run  previewed: 2 fixes");
    expect(lines[1]).toBe("  lexicon  lexicon doctor  missing: not installed");
    expect(lines.at(-1)).toBe(
      "  Nothing was changed. To apply: stack doctor --ecosystem --fix --apply locus",
    );
  });

  test("preview with no capable tool says so instead of suggesting an empty --apply", () => {
    const lines = formatFixReport({
      mode: "preview",
      stopped_at: null,
      tools: [
        {
          tool: "locus",
          capability: null,
          command: "locus doctor",
          preview: null,
          outcome: "no_capability",
        },
      ],
    });
    expect(lines.at(-1)).toBe("  Nothing was changed. No installed tool advertises doctor-fix.");
    expect(lines.join("\n")).not.toContain("--apply");
  });

  test("a manual-only tool is never offered to --apply and is named with its reason", () => {
    const lines = formatFixReport({
      mode: "preview",
      stopped_at: null,
      tools: [
        {
          ...base,
          tool: "phantom",
          command: "phantom doctor --fix",
          outcome: "available",
          manual_apply: "phantom doctor --fix --apply",
          manual_reason: "it rewrites your vault",
        },
      ],
    });
    const text = lines.join("\n");
    expect(text).not.toContain("stack doctor --ecosystem --fix --apply");
    expect(text).toContain("  Nothing was changed.");
    expect(text).toContain(
      "Run Phantom repairs directly, not through Stack: phantom doctor --fix --apply  (it rewrites your vault)",
    );
  });

  test("apply mode prints no 'Nothing was changed' footer and shows failure detail", () => {
    const lines = formatFixReport({
      mode: "apply",
      stopped_at: "locus",
      tools: [
        {
          ...base,
          tool: "locus",
          command: "locus doctor --fix",
          outcome: "refused",
          detail: "exited 1",
        },
        {
          ...base,
          tool: "lexicon",
          command: "lexicon doctor --fix",
          outcome: "not_run",
          detail: "stopped at locus",
        },
      ],
    });
    expect(lines).toEqual([
      "  locus  locus doctor --fix  refused: exited 1",
      "  lexicon  lexicon doctor --fix  not_run: stopped at locus",
    ]);
  });
});
