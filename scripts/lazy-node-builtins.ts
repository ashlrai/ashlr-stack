/**
 * Bun.build plugin for the Node bundles (packages/cli and packages/mcp).
 *
 * Node's ESM loader builds a module namespace for a builtin by reading every
 * export, which runs each lazy getter. So `import { existsSync } from
 * "node:fs"` also loads `fs.promises`, the fs streams, readline and the REPL
 * history module (30 internal modules), and `import { parseArgs } from
 * "node:util"` loads 33. `require()` returns the same object without reading
 * the getters. On Node 26 the eager loads cost about 5 ms per process: every
 * `stack` run, every MCP server start, and every MCP tool call that spawns
 * the CLI.
 *
 * The plugin points those specifiers at a small module that `require()`s the
 * builtin and re-exports one `const` per export. Each is marked pure, so
 * tree-shaking keeps only the names a chunk imports, and only those
 * properties are read.
 *
 * Only builtins whose ESM import costs more than `require()` are listed
 * (internal modules loaded on Node 26: fs 30 vs 2, process 36 vs 2, util 33
 * vs 2). The rest cost the same either way and stay plain imports. Dynamic
 * `import()`s stay plain too: they are already off the startup path, and Bun
 * keeps every export of a module that is imported as a namespace.
 */
import { createRequire } from "node:module";

/** Builtins the plugin rewrites, without the `node:` prefix. */
export const LAZY_BUILTINS = ["fs", "process", "util"] as const;

const NAMESPACE = "lazy-node-builtin";
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** Source of the module that replaces `specifier`. Exported for the tests. */
export function lazyBuiltinSource(
  specifier: string,
  exportNames: string[] = Object.keys(createRequire(import.meta.url)(specifier)),
): string {
  const lines = [
    'import { createRequire } from "node:module";',
    `const builtin = /* @__PURE__ */ createRequire(import.meta.url)(${JSON.stringify(specifier)});`,
    "export default builtin;",
  ];
  for (const name of exportNames) {
    if (name === "default" || !IDENTIFIER.test(name)) continue;
    lines.push(`export const ${name} = /* @__PURE__ */ (() => builtin.${name})();`);
  }
  return `${lines.join("\n")}\n`;
}

export const lazyNodeBuiltins: Bun.BunPlugin = {
  name: "lazy-node-builtins",
  setup(build) {
    // Matches `node:fs` and bare `fs`; dependencies use both. Subpaths such
    // as `node:fs/promises` do not match and stay plain imports.
    const filter = new RegExp(`^(?:node:)?(?:${LAZY_BUILTINS.join("|")})$`);
    build.onResolve({ filter }, (args) => {
      if (args.kind !== "import-statement") return undefined;
      // The stand-in's path names the builtin without the `node:` scheme, so
      // the bundler never confuses it with the builtin itself.
      const name = args.path.startsWith("node:") ? args.path.slice("node:".length) : args.path;
      return { path: `lazy-${name}`, namespace: NAMESPACE };
    });
    build.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => ({
      contents: lazyBuiltinSource(`node:${args.path.slice("lazy-".length)}`),
      loader: "js",
    }));
  },
};
