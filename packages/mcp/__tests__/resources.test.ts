import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readResource, resolveResource } from "../src/resources.ts";

function message(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("expected a throw");
}

describe("resolveResource", () => {
  const cwd = mkdtempSync(join(tmpdir(), "stack-res-"));

  test("an unknown URI lists the valid ones", () => {
    const m = message(() => resolveResource("file:///etc/passwd", cwd));
    expect(m).toContain('Unknown resource "file:///etc/passwd"');
    expect(m).toContain("stack://current/.stack.toml");
    expect(m).toContain("stack://current/.mcp.json");
  });

  test("an empty file name is unknown, not a refusal", () => {
    expect(message(() => resolveResource("stack://current/", cwd))).toContain("Unknown resource");
  });

  test("a file outside the allow-list is refused and the allowed files are named", () => {
    const m = message(() => resolveResource("stack://current/../secret", cwd));
    expect(m).toContain('Refusing to read "../secret"');
    expect(m).toContain(".stack.toml, .stack.local.toml, .mcp.json");
  });

  test("a missing .stack.toml names the directory and `stack init`", () => {
    const m = message(() => resolveResource("stack://current/.stack.toml", cwd));
    expect(m).toContain(`does not exist in ${cwd}`);
    expect(m).toContain("`stack init`");
  });

  test("a missing .mcp.json points at `stack add`", () => {
    expect(message(() => resolveResource("stack://current/.mcp.json", cwd))).toContain(
      "`stack add <provider>`",
    );
  });

  test("an existing file resolves", () => {
    writeFileSync(join(cwd, ".stack.toml"), "");
    expect(resolveResource("stack://current/.stack.toml", cwd)).toEqual({
      rel: ".stack.toml",
      path: join(cwd, ".stack.toml"),
    });
  });
});

describe("readResource", () => {
  test("returns the text with the MIME type of the file", () => {
    const cwd = mkdtempSync(join(tmpdir(), "stack-mcp-read-"));
    writeFileSync(join(cwd, ".stack.toml"), "[stack]\n");
    writeFileSync(join(cwd, ".mcp.json"), "{}");
    expect(readResource("stack://current/.stack.toml", cwd)).toEqual({
      mimeType: "application/toml",
      text: "[stack]\n",
    });
    expect(readResource("stack://current/.mcp.json", cwd).mimeType).toBe("application/json");
  });

  test("a directory of that name says so, with the fix", () => {
    const cwd = mkdtempSync(join(tmpdir(), "stack-mcp-read-"));
    mkdirSync(join(cwd, ".mcp.json"));
    const m = message(() => readResource("stack://current/.mcp.json", cwd));
    expect(m).toBe(
      `Cannot read ${join(cwd, ".mcp.json")}: it is a directory, not a file. Remove or rename it, then retry.`,
    );
    expect(m).not.toContain("EISDIR");
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "an unreadable file names the path and the chmod",
    () => {
      const cwd = mkdtempSync(join(tmpdir(), "stack-mcp-read-"));
      const path = join(cwd, ".stack.toml");
      writeFileSync(path, "");
      chmodSync(path, 0o000);
      const m = message(() => readResource("stack://current/.stack.toml", cwd));
      expect(m).toContain(`Cannot read ${path}: permission denied.`);
      expect(m).toContain(`chmod u+r ${path}`);
    },
  );
});
