import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import type { StackConfig } from "./config.ts";
import { BUNDLED_TEMPLATES } from "./templates.generated.ts";

/**
 * Starter `.stack.toml` templates. The sources are `templates/<name>/stack.toml`
 * at the monorepo root; `scripts/gen-bundled-templates.mjs` embeds them in
 * `templates.generated.ts`, so the npm bundle and the standalone binaries carry
 * them. Nothing is read from the working directory: a project's own
 * `templates/` folder is not a Stack template source.
 *
 * `STACK_TEMPLATES_DIR` replaces the embedded set with a directory of
 * `<name>/stack.toml` files (tests, custom installs).
 */
function templateSources(): Record<string, string> {
  const dir = process.env.STACK_TEMPLATES_DIR;
  if (!dir || !existsSync(dir)) return BUNDLED_TEMPLATES;
  const sources: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name, "stack.toml");
    if (entry.isDirectory() && existsSync(path)) sources[entry.name] = readFileSync(path, "utf-8");
  }
  return sources;
}

export function listTemplates(): string[] {
  return Object.keys(templateSources()).sort();
}

export async function loadTemplate(name: string): Promise<StackConfig | undefined> {
  const sources = templateSources();
  if (!Object.hasOwn(sources, name)) return undefined;
  return parseToml(sources[name]!) as unknown as StackConfig;
}
