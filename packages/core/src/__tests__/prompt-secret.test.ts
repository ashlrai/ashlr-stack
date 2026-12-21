import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * `promptSecret` is how every provider asks for a pasted credential. With a
 * host prompt (the CLI's masked @clack field) it delegates; without one it
 * writes the question to stderr and reads one line of stdin. The fallback runs
 * in a child process because it owns the real stdin.
 */

const HELPERS = resolve(import.meta.dir, "../providers/_helpers.ts");
const dir = mkdtempSync(join(tmpdir(), "stack-prompt-secret-"));
const script = join(dir, "prompt.ts");
writeFileSync(
  script,
  `import { promptSecret } from ${JSON.stringify(HELPERS)};
const value = await promptSecret(
  { cwd: process.cwd(), interactive: true, log: () => {} },
  { message: "Paste your key", howTo: "Create one at https://example.test/keys" },
);
process.stdout.write(JSON.stringify({ value }));
`,
);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function ask(stdin: string): { code: number | null; stdout: string; stderr: string } {
  const r = spawnSync("bun", [script], { input: stdin, encoding: "utf8", timeout: 20_000 });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

describe("promptSecret without a host prompt", () => {
  test("asks on stderr, keeps stdout clean and returns the trimmed first line", () => {
    const r = ask("  sk-first \r\nsecond line\n");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ value: "sk-first" });
    expect(r.stderr).toContain("Create one at https://example.test/keys");
    expect(r.stderr).toContain("Paste your key: ");
    // The pasted value is never echoed back by Stack itself.
    expect(r.stderr).not.toContain("sk-first");
  });

  test("stdin that closes before a newline still answers with what was read", () => {
    const r = ask("sk-no-newline");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ value: "sk-no-newline" });
  });

  test("an empty, closed stdin answers with an empty paste instead of hanging", () => {
    const r = ask("");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ value: "" });
  });
});

describe("promptSecret with a host prompt", () => {
  test("delegates to the host as a secret request and trims the answer", async () => {
    const { promptSecret } = await import("../providers/_helpers.ts");
    const seen: unknown[] = [];
    const value = await promptSecret(
      {
        cwd: dir,
        interactive: true,
        log: () => {},
        prompt: async (req) => {
          seen.push(req);
          return "  sk-host \n";
        },
      },
      { message: "Paste your key", howTo: "Create one" },
    );
    expect(value).toBe("sk-host");
    expect(seen).toEqual([{ message: "Paste your key", howTo: "Create one", secret: true }]);
  });
});
