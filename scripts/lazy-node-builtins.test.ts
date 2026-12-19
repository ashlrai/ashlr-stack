import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LAZY_BUILTINS, lazyBuiltinSource, lazyNodeBuiltins } from "./lazy-node-builtins.ts";

describe("lazyBuiltinSource", () => {
  test("re-exports each identifier export as a pure const off require()", () => {
    const source = lazyBuiltinSource("node:fs", ["existsSync", "default", "not-an-identifier"]);
    expect(source).toContain('createRequire(import.meta.url)("node:fs")');
    expect(source).toContain("export default builtin;");
    expect(source).toContain(
      "export const existsSync = /* @__PURE__ */ (() => builtin.existsSync)();",
    );
    expect(source).not.toContain("not-an-identifier");
    expect(source.match(/^export default/gm)?.length).toBe(1);
  });

  test("lists every export of the real module by default", () => {
    const source = lazyBuiltinSource("node:util");
    expect(source).toContain("export const parseArgs =");
    expect(source).toContain("export const inspect =");
  });

  test("covers the builtins whose ESM import runs lazy getters", () => {
    expect([...LAZY_BUILTINS]).toEqual(["fs", "process", "util"]);
  });
});

describe("lazyNodeBuiltins plugin", () => {
  let dir = "";
  let out = "";
  let bundle = "";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "lazy-builtins-"));
    out = join(dir, "out");
    writeFileSync(
      join(dir, "entry.ts"),
      [
        'import { existsSync } from "node:fs";',
        'import { statSync } from "fs";',
        'import { parseArgs } from "node:util";',
        'import { join } from "node:path";',
        "console.log(JSON.stringify({",
        "  exists: existsSync(join('/', '.')),",
        "  dir: statSync('/').isDirectory(),",
        "  parseArgs: typeof parseArgs,",
        "  promises: process.moduleLoadList.includes('NativeModule internal/fs/promises'),",
        "}));",
        'const { readFileSync } = await import("node:fs");',
        "console.log(typeof readFileSync);",
      ].join("\n"),
    );
    const result = await Bun.build({
      entrypoints: [join(dir, "entry.ts")],
      outdir: out,
      target: "node",
      format: "esm",
      splitting: true,
      plugins: [lazyNodeBuiltins],
    });
    if (!result.success) throw new Error(result.logs.join("\n"));
    bundle = readdirSync(out)
      .map((f) => readFileSync(join(out, f), "utf8"))
      .join("\n");
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("replaces static imports of node:fs, bare fs and node:util", () => {
    expect(bundle).not.toMatch(/from "(?:node:)?(?:fs|util)"/);
    expect(bundle).toContain('("node:fs")');
    expect(bundle).toContain('("node:util")');
    // Builtins outside the list keep their plain import.
    expect(bundle).toContain('from "node:path"');
  });

  test("keeps only the exports the bundle uses", () => {
    expect(bundle).toMatch(/=> builtin\d*\.existsSync\)/);
    expect(bundle).toMatch(/=> builtin\d*\.statSync\)/);
    expect(bundle).toMatch(/=> builtin\d*\.parseArgs\)/);
    // `promises` is the getter that loads readline and the fs watchers.
    expect(bundle).not.toMatch(/=> builtin\d*\.promises\)/);
    expect(bundle).not.toMatch(/=> builtin\d*\.inspect\)/);
  });

  test("leaves dynamic import() of a builtin alone", () => {
    expect(bundle).toContain('import("node:fs")');
  });

  test("runs under node without loading fs.promises at startup", () => {
    const run = spawnSync("node", [join(out, "entry.js")], { encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    const [first, second] = run.stdout.trim().split("\n");
    expect(JSON.parse(first ?? "")).toEqual({
      exists: true,
      dir: true,
      parseArgs: "function",
      promises: false,
    });
    expect(second).toBe("function");
  });
});
