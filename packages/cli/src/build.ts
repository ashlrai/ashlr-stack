/**
 * Bundle src/index.ts into dist/ for Node (`bun run build`).
 *
 * Passes `splitting: true` so lazy command and provider `import()`s stay lazy
 * in `dist/` (keeping `stack --version` cold-start parsing minimal), clears
 * stale chunks from `dist/`, and merges duplicate trailing `export { ... };`
 * blocks that Bun 1.2.0's `--splitting` bundler emits on chunks imported both
 * statically and dynamically.
 *
 * The package.json build script then adds the node shebang and the exec bit.
 */
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const packageDir = join(import.meta.dir, "..");
const distDir = join(packageDir, "dist");

const TRAILING_EXPORTS = /(?:\r?\nexport\s*\{[^}]*\};?\s*){2,}$/;

function mergeDuplicateTrailingExports(source: string): string {
  const match = source.match(TRAILING_EXPORTS);
  if (!match) return source;
  const specifiers = new Map<string, string>();
  for (const block of match[0].matchAll(/export\s*\{([^}]*)\};?/g)) {
    for (const raw of block[1].split(",")) {
      const spec = raw.trim();
      if (!spec) continue;
      const parts = spec.split(/\s+as\s+/);
      const exported = parts[parts.length - 1];
      if (!specifiers.has(exported)) specifiers.set(exported, spec);
    }
  }
  const merged = `\nexport {\n  ${[...specifiers.values()].join(",\n  ")}\n};\n`;
  return `${source.slice(0, match.index)}${merged}`;
}

rmSync(distDir, { recursive: true, force: true });

const result = await Bun.build({
  entrypoints: [join(packageDir, "src", "index.ts")],
  outdir: distDir,
  target: "node",
  format: "esm",
  splitting: true,
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

for (const file of readdirSync(distDir)) {
  if (!file.endsWith(".js")) continue;
  const fullPath = join(distDir, file);
  const content = readFileSync(fullPath, "utf8");
  const fixed = mergeDuplicateTrailingExports(content);
  if (fixed !== content) writeFileSync(fullPath, fixed);
}
