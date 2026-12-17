import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeMcpEntry, removeMcpEntry } from "../mcp-writer.ts";

/**
 * Behavior of the project `.mcp.json` file itself (client mirroring has its
 * own suite in mcp-mirror.test.ts).
 */

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});
function project(): string {
  const d = mkdtempSync(join(tmpdir(), "stack-mcp-writer-"));
  dirs.push(d);
  return d;
}
const read = (cwd: string) => JSON.parse(readFileSync(join(cwd, ".mcp.json"), "utf-8"));

describe("mergeMcpEntry", () => {
  test("creates .mcp.json and writes only the fields the entry sets", async () => {
    const cwd = project();
    await mergeMcpEntry({ name: "remote", type: "http", url: "https://x.test/mcp" }, cwd);
    expect(read(cwd)).toEqual({
      mcpServers: { remote: { type: "http", url: "https://x.test/mcp" } },
    });
  });

  test("keeps other servers and unrelated top-level keys, and replaces a same-name entry", async () => {
    const cwd = project();
    writeFileSync(
      join(cwd, ".mcp.json"),
      JSON.stringify({
        note: "keep",
        mcpServers: { other: { command: "o" }, s: { command: "old" } },
      }),
    );
    await mergeMcpEntry({ name: "s", type: "stdio", command: "npx", args: ["-y", "pkg"] }, cwd);
    expect(read(cwd)).toEqual({
      note: "keep",
      mcpServers: {
        other: { command: "o" },
        s: { type: "stdio", command: "npx", args: ["-y", "pkg"] },
      },
    });
  });

  test("a file without mcpServers gains the key", async () => {
    const cwd = project();
    writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ note: "x" }));
    await mergeMcpEntry({ name: "s", type: "stdio", command: "c" }, cwd);
    expect(read(cwd)).toEqual({ note: "x", mcpServers: { s: { type: "stdio", command: "c" } } });
  });

  test("invalid JSON is refused with the path and a fix, and the file is not overwritten", async () => {
    const cwd = project();
    const path = join(cwd, ".mcp.json");
    writeFileSync(path, "{ not json");
    await expect(mergeMcpEntry({ name: "s", type: "stdio", command: "c" }, cwd)).rejects.toThrow(
      /Cannot update .*\.mcp\.json: it is not valid JSON.*Fix or delete the file/,
    );
    expect(readFileSync(path, "utf-8")).toBe("{ not json");
  });

  test("an unreadable .mcp.json (a directory) is reported as unreadable, not as bad JSON", async () => {
    const cwd = project();
    mkdirSync(join(cwd, ".mcp.json"));
    const err = await mergeMcpEntry({ name: "s", type: "stdio", command: "c" }, cwd).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err).toBeDefined();
    expect(err?.message).not.toContain("not valid JSON");
    expect(err?.message).toContain(".mcp.json");
  });
});

describe("removeMcpEntry", () => {
  test("removes only the named server", async () => {
    const cwd = project();
    await mergeMcpEntry({ name: "a", type: "stdio", command: "a" }, cwd);
    await mergeMcpEntry({ name: "b", type: "stdio", command: "b" }, cwd);
    await removeMcpEntry("a", cwd);
    expect(Object.keys(read(cwd).mcpServers)).toEqual(["b"]);
  });

  test("is a no-op without a .mcp.json and for a name that is not there", async () => {
    const cwd = project();
    await removeMcpEntry("ghost", cwd);
    expect(() => readFileSync(join(cwd, ".mcp.json"))).toThrow();

    await mergeMcpEntry({ name: "a", type: "stdio", command: "a" }, cwd);
    const before = readFileSync(join(cwd, ".mcp.json"), "utf-8");
    await removeMcpEntry("ghost", cwd);
    expect(readFileSync(join(cwd, ".mcp.json"), "utf-8")).toBe(before);
  });

  test("invalid JSON is refused rather than clobbered", async () => {
    const cwd = project();
    writeFileSync(join(cwd, ".mcp.json"), "[[");
    await expect(removeMcpEntry("a", cwd)).rejects.toThrow(/not valid JSON/);
    expect(readFileSync(join(cwd, ".mcp.json"), "utf-8")).toBe("[[");
  });
});
