/**
 * dist/index.js is what `npx @ashlr/stack` and every MCP tool call that falls
 * back to the CLI load. Bun 1.3's bundler emits a second copy of modules the
 * entry imports when src/index.ts starts with a `#!` line, which cost about
 * 54 KB (6%) of the bundle. The entry carries no shebang; the build script
 * adds the node one. These checks fail if the duplication comes back.
 *
 * The build passes `--splitting`, so the lazy `import()`s in src/index.ts
 * stay lazy in the shipped bundle: dist/index.js parses only its eager
 * chunks on every run, and each command's code loads when that command
 * dispatches. A single-file bundle parses ~800 KB of command code on
 * `stack --version`; the split entry keeps that path near 15 KB.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const packageDir = join(import.meta.dir, "..", "..");
const distDir = join(packageDir, "dist");
const bundlePath = join(distDir, "index.js");
let bundle = "";
let entry = "";
let chunkFiles: string[] = [];

beforeAll(() => {
  // Rebuild so the assertions see the current source and build script.
  const build = spawnSync(process.execPath, ["run", "build"], { cwd: packageDir, stdio: "pipe" });
  if (build.status !== 0) throw new Error(`cli build failed:\n${build.stdout}${build.stderr}`);
  // The dedup contract holds across the whole dist directory: a module emitted
  // into two chunks would run its top-level side effects twice per process.
  chunkFiles = readdirSync(distDir)
    .filter((f) => f.endsWith(".js"))
    .sort();
  entry = readFileSync(bundlePath, "utf8");
  bundle = chunkFiles.map((f) => readFileSync(join(distDir, f), "utf8")).join("\n");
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

/**
 * `file` plus its static imports, transitively. For index.js that is what
 * loads before argv is read; for a command chunk, what dispatching it loads.
 */
function staticClosure(entryFile = "index.js"): Map<string, string> {
  const files = new Map<string, string>();
  const queue = [entryFile];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (files.has(file)) continue;
    const text = readFileSync(join(distDir, file), "utf8");
    files.set(file, text);
    // `import { a } from "./x.js"` and the bare `import"./x.js"` Bun emits for
    // a chunk whose bindings are unused; `import("./x.js")` stays lazy.
    for (const match of text.matchAll(/(?:from|^import)\s*"\.\/([^"]+)"/gm)) queue.push(match[1]);
  }
  return files;
}

describe("dist/index.js", () => {
  test("is an executable node bundle", () => {
    expect(entry.split("\n", 1)[0]).toBe("#!/usr/bin/env node");
    // Windows has no POSIX execute bits; npm writes a .cmd shim there instead.
    if (process.platform !== "win32") expect(statSync(bundlePath).mode & 0o111).not.toBe(0);
  });

  test("splits lazy imports into chunk files", () => {
    // Without --splitting the entry reverts to one ~800 KB file that every
    // invocation — `stack --version` included — must parse.
    expect(chunkFiles.length).toBeGreaterThan(1);
  });

  test("eager imports stay small", () => {
    // --version and --ashlr-handshake answer before citty or any command
    // module loads; their cost is the entry's static-import closure. The
    // single-file bundle put ~800 KB on this path; keep it under 64 KB.
    let bytes = 0;
    for (const text of staticClosure().values()) bytes += text.length;
    expect(bytes).toBeLessThan(64 * 1024);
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

describe("@ashlr/stack-core imports", () => {
  /** Shipped CLI sources: everything under src/ except tests and their helpers. */
  function shippedSources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "__tests__" ? [] : shippedSources(path);
      return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
    });
  }

  test("name the module, not the package barrel", () => {
    // The barrel re-exports all of core, and the split build keeps every
    // module a chunk imports: `stack fleet-waste` loaded 300 KB in 31 files
    // (pipeline, AI recipes, TOML, the Phantom client) to reach `isRecord`.
    // Import `@ashlr/stack-core/<module>` so a command loads what it uses.
    const barrel = /(?:from|import\()\s*"@ashlr\/stack-core"/;
    const offenders = shippedSources(join(packageDir, "src")).filter((file) =>
      barrel.test(readFileSync(file, "utf8")),
    );
    expect(offenders.map((file) => file.slice(packageDir.length + 1))).toEqual([]);
  });

  // Read-only commands whose module statically loads no provisioning code:
  // the pipeline, the Phantom client (child_process) and the TOML parser
  // load only when a subcommand that needs them runs. `stack templates`
  // (list) paid ~7 ms per run for `templates apply`'s imports.
  test.each([
    ["fleetWasteCommand", "../core/src/fleet/is-record.ts", ["smol-toml/"]],
    ["templatesCommand", "../core/src/templates.ts", []],
  ])("%s loads no provisioning code", (command, uses, alsoAbsent) => {
    // src/build.ts names chunks by hash only, so find the chunk through the
    // command it exports.
    const chunk = entry.match(
      new RegExp(`import\\("\\./([\\w-]+\\.js)"\\)\\.then\\(\\(m\\) => m\\.${command}\\)`),
    )?.[1];
    expect(chunk).toBeDefined();
    // Bun heads each bundled module with a `// <source path>` comment.
    const modules = [...staticClosure(chunk).values()].flatMap((text) =>
      [...text.matchAll(/^\/\/ (\S+\.[cm]?[jt]s)$/gm)].map((match) => match[1]),
    );
    expect(modules).toContain(uses);
    for (const heavy of ["core/src/pipeline.ts", "core/src/phantom.ts", ...alsoAbsent]) {
      expect(modules.filter((module) => module.includes(heavy))).toEqual([]);
    }
  });
});

/**
 * Node's ESM loader reads every export of a builtin it imports, which runs
 * the lazy getters: `node:fs` brings fs.promises, readline and the REPL
 * history module, `node:util` brings worker_threads. src/build.ts loads those
 * builtins through `require()` instead (scripts/lazy-node-builtins.ts), and
 * bin/stack.mjs does the same by hand. These checks keep the common paths
 * from loading modules they never use.
 */
describe("builtin loading under node", () => {
  test("dist/ has no static import of node:fs, node:util or node:process", () => {
    expect(bundle).not.toMatch(/^import [^;]*from "(?:node:)?(?:fs|util|process)";$/m);
    expect(bundle).not.toMatch(/^} from "(?:node:)?(?:fs|util|process)";$/m);
  });

  test("bin/stack.mjs imports neither node:fs nor node:child_process statically", () => {
    const launcher = readFileSync(join(packageDir, "bin", "stack.mjs"), "utf8");
    expect(launcher).not.toMatch(/^import [^;]*from "node:(?:fs|child_process)";$/m);
  });

  test("`stack --help` loads no child_process, fs.promises, readline or worker_threads", () => {
    const dir = mkdtempSync(join(tmpdir(), "stack-builtins-"));
    try {
      // CommonJS on purpose: require() reads no lazy getters, so the probe
      // itself loads nothing it then reports.
      const probe = join(dir, "probe.cjs");
      writeFileSync(
        probe,
        "process.on('exit', () => require('fs').writeSync(2, '\\n@@' + JSON.stringify(process.moduleLoadList) + '\\n'));\n",
      );
      const run = spawnSync(
        "node",
        ["--require", probe, join(packageDir, "bin", "stack.mjs"), "--help"],
        {
          encoding: "utf8",
          env: { ...process.env, NO_COLOR: "1" },
        },
      );
      expect(run.status, run.stderr).toBe(0);
      const line = run.stderr.split("\n").find((l) => l.startsWith("@@")) ?? "@@[]";
      const loaded = new Set(JSON.parse(line.slice(2)) as string[]);
      expect(loaded.size).toBeGreaterThan(0);
      for (const name of [
        "child_process",
        "internal/fs/promises",
        "internal/repl/history",
        "internal/readline/interface",
        "worker_threads",
      ]) {
        expect(loaded.has(`NativeModule ${name}`)).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
