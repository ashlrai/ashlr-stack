import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  atomicWriteJsonFile,
  atomicWriteText,
  formatJson,
  parseJsonText,
  readJsonFile,
  writeJsonFile,
} from "../json-file.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "stack-json-file-"));

describe("json-file helpers", () => {
  test("formatJson writes pretty JSON with a trailing newline", () => {
    expect(formatJson({ b: 2, a: 1 })).toBe('{\n  "b": 2,\n  "a": 1\n}\n');
  });

  test("parseJsonText preserves JSON.parse behavior", () => {
    expect(parseJsonText<{ ok: boolean }>('{"ok":true}')).toEqual({ ok: true });
    expect(() => parseJsonText("{broken")).toThrow();
  });

  test("writeJsonFile and readJsonFile round-trip nested data", async () => {
    const dir = tmp();
    const path = join(dir, "nested", "config.json");
    const value = { mcpServers: { demo: { command: "npx", args: ["-y", "x"] } } };
    await writeJsonFile(path, value);
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf-8")).toBe(`${JSON.stringify(value, null, 2)}\n`);
    expect(await readJsonFile<typeof value>(path)).toEqual(value);
  });

  test("atomicWriteText overwrites in place", async () => {
    const dir = tmp();
    const path = join(dir, "file.txt");
    writeFileSync(path, "before");
    await atomicWriteText(path, "after");
    expect(readFileSync(path, "utf-8")).toBe("after");
  });

  test("atomicWriteJsonFile writes pretty JSON with a trailing newline", async () => {
    const dir = tmp();
    const path = join(dir, "state.json");
    await atomicWriteJsonFile(path, { enabled: true });
    expect(readFileSync(path, "utf-8")).toBe('{\n  "enabled": true\n}\n');
  });
});
