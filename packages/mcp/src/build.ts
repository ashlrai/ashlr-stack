/**
 * Bundle src/server.ts into dist/server.js for Node (`bun run build`).
 *
 * This is the plain `bun build src/server.ts --target node --format esm
 * --splitting` with two plugins.
 *
 * lazy-node-builtins (scripts/lazy-node-builtins.ts) loads `node:fs`,
 * `node:process` and `node:util` through `require()`, so Node does not run
 * every lazy getter of those modules on each server start.
 *
 * no-ajv replaces the MCP SDK's `validation/ajv-provider.js` with
 * NoJsonSchemaValidator (see no-schema-validator.ts). The server never uses
 * Ajv, but the SDK's Server and Client import it statically, so a plain build
 * ships Ajv, ajv-formats and fast-uri: about 240 KB of the 730 KB bundle,
 * parsed on every server start.
 *
 * Because the bundle inlines the SDK, package.json lists it under
 * devDependencies: users installing ashlr-stack-mcp get 9 packages, not 105.
 *
 * The package.json build script then adds the node shebang and the exec bit.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
// biome-ignore lint: diagnostic
import { lazyNodeBuiltins as _unused } from "../../../scripts/lazy-node-builtins.ts";

const packageDir = join(import.meta.dir, "..");
const outdir = join(packageDir, "dist");
const validator = join(import.meta.dir, "no-schema-validator.ts");

// Chunk names are content hashes, so a rebuild into a used dist/ would leave
// the previous build's chunks behind for `npm pack` to ship.
rmSync(outdir, { recursive: true, force: true });

const result = await Bun.build({
  entrypoints: [join(packageDir, "src", "server.ts")],
  outdir,
  target: "node",
  format: "esm",
  // Keep local-tools.ts's `await import()`s lazy in dist/. Without splitting
  // Bun inlines @ashlr/stack-core's reports and scan pipeline (all 45
  // provider adapters, node:crypto, node:os) into server.js, and every
  // server start parses and links them even when no catalog tool is called.
  splitting: true,
  plugins: [
    // DIAGNOSTIC BRANCH ONLY (never merged): build without the plugin.
    {
      name: "no-ajv",
      setup(build) {
        build.onResolve({ filter: /[\\/]validation[\\/]ajv-provider\.js$/ }, () => ({
          path: validator,
        }));
      },
    },
  ],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
for (const output of result.outputs) {
  console.log(`${output.path} ${(output.size / 1024).toFixed(0)} KB`);
}
