/**
 * Bundle src/index.ts into dist/ for Node (`bun run build`).
 *
 * The same as `bun build src/index.ts --target node --format esm --splitting`
 * plus the lazy-node-builtins plugin (scripts/lazy-node-builtins.ts), which
 * needs the Bun.build API: `node:fs` / `node:util` / `node:http` imports load
 * through `require()`, so Node no longer runs every lazy getter of those
 * modules on each `stack` run.
 *
 * `--splitting` keeps src/index.ts's lazy `import()`s lazy in dist/; see
 * src/__tests__/bundle.test.ts. The package.json build script then adds the
 * node shebang and the exec bit.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
// biome-ignore lint: diagnostic
import { lazyNodeBuiltins as _unused } from "../../../scripts/lazy-node-builtins.ts";

const packageDir = join(import.meta.dir, "..");
const outdir = join(packageDir, "dist");

// Chunk names are content hashes, so a rebuild into a used dist/ would leave
// the previous build's chunks behind for `npm pack` to ship.
rmSync(outdir, { recursive: true, force: true });

const result = await Bun.build({
  entrypoints: [join(packageDir, "src", "index.ts")],
  outdir,
  target: "node",
  format: "esm",
  splitting: true,
  // DIAGNOSTIC BRANCH ONLY (never merged): build without the plugin.
  plugins: [],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
