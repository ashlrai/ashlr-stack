/**
 * dist/index.js is what `npx @ashlr/stack` and every MCP tool call that falls
 * back to the CLI load. Bun 1.3's bundler emits a second copy of modules the
 * entry imports when src/index.ts starts with a `#!` line, which cost about
 * 54 KB (6%) of the bundle. The entry carries no shebang; the build script
 * adds the node one. These checks fail if the duplication comes back.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const packageDir = join(import.meta.dir, "..", "..");
const bundlePath = join(packageDir, "dist", "index.js");
let bundle = "";

beforeAll(() => {
  // Rebuild so the assertions see the current source and build script.
  const build = spawnSync(process.execPath, ["run", "build"], { cwd: packageDir, stdio: "pipe" });
  if (build.status !== 0) throw new Error(`cli build failed:\n${build.stdout}${build.stderr}`);
  bundle = readFileSync(bundlePath, "utf8");
}, 60_000);

/**
 * Definitions of `name`, counting the `name2` renames a second copy gets. A
 * lazily loaded module assigns its consts inside an `__esm` wrapper
 * (`  NAME = {`), an eager one declares them (`var NAME = {`).
 */
function definitions(kind: "function" | "const", name: string): number {
  const pattern = kind === "function" ? `^function ${name}\\d*\\(` : `^\\s*(?:var )?${name}\\d* = `;
  return bundle.match(new RegExp(pattern, "gm"))?.length ?? 0;
}

describe("dist/index.js", () => {
  test("is an executable node bundle", () => {
    expect(bundle.split("\n", 1)[0]).toBe("#!/usr/bin/env node");
    // Windows has no POSIX execute bits; npm writes a .cmd shim there instead.
    if (process.platform !== "win32") expect(statSync(bundlePath).mode & 0o111).not.toBe(0);
  });

  test("bundles each module once", () => {
    // citty, the entry's first static import, and a module the entry and the
    // commands both import: each was emitted twice when the entry had `#!`.
    expect(definitions("function", "defineCommand")).toBe(1);
    expect(definitions("const", "EXIT_CODES")).toBe(1);
  });

  test("source entry has no shebang", () => {
    const source = readFileSync(join(packageDir, "src", "index.ts"), "utf8");
    expect(source.startsWith("#!")).toBe(false);
  });
});
