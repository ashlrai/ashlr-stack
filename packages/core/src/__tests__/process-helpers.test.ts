import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileStartsWithShebang, pickEnv } from "../phantom-process.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function scratch(): string {
  const d = mkdtempSync(join(tmpdir(), "stack-proc-"));
  dirs.push(d);
  return d;
}

describe("pickEnv", () => {
  test("copies only the named keys and never anything else", () => {
    const env = pickEnv({ PATH: "/bin", SECRET_TOKEN: "x", HOME: "/h" }, ["PATH", "HOME"]);
    expect(env).toEqual({ PATH: "/bin", HOME: "/h" });
  });

  test("skips unset keys; keeps empty strings unless omitEmpty is set", () => {
    const source = { A: "", B: "b" };
    expect(pickEnv(source, ["A", "B", "C"])).toEqual({ A: "", B: "b" });
    expect(pickEnv(source, ["A", "B", "C"], { omitEmpty: true })).toEqual({ B: "b" });
  });
});

describe("fileStartsWithShebang", () => {
  test("true only when the first two bytes are #!", () => {
    const d = scratch();
    writeFileSync(join(d, "script"), "#!/bin/sh\necho hi\n");
    writeFileSync(join(d, "plain"), "echo hi\n");
    writeFileSync(join(d, "hash"), "# comment\n");
    expect(fileStartsWithShebang(join(d, "script"))).toBe(true);
    expect(fileStartsWithShebang(join(d, "plain"))).toBe(false);
    expect(fileStartsWithShebang(join(d, "hash"))).toBe(false);
  });

  test("a short, empty, missing or directory path is false and never throws", () => {
    const d = scratch();
    writeFileSync(join(d, "one"), "#");
    writeFileSync(join(d, "empty"), "");
    mkdirSync(join(d, "dir"));
    expect(fileStartsWithShebang(join(d, "one"))).toBe(false);
    expect(fileStartsWithShebang(join(d, "empty"))).toBe(false);
    expect(fileStartsWithShebang(join(d, "missing"))).toBe(false);
    expect(fileStartsWithShebang(join(d, "dir"))).toBe(false);
  });
});
