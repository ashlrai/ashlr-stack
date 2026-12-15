import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import type { StackConfig } from "./config.ts";
import { BUILTIN_TEMPLATES } from "./templates-builtin.ts";

/**
 * Starter templates live in `templates/<name>/stack.toml` at the monorepo root
 * and are embedded in `templates-builtin.ts`, so the npm bundle and compiled
 * binaries carry them. `STACK_TEMPLATES_DIR` replaces them with a directory on
 * disk. The working directory is never searched: a project's own `templates/`
 * folder is not a Stack template source.
 */

function overrideDir(): string | undefined {
  const dir = process.env.STACK_TEMPLATES_DIR;
  return dir && existsSync(dir) ? dir : undefined;
}

export function listTemplates(): string[] {
  const dir = overrideDir();
  if (!dir) return Object.keys(BUILTIN_TEMPLATES).sort();
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export async function loadTemplate(name: string): Promise<StackConfig | undefined> {
  const dir = overrideDir();
  let raw: string | undefined;
  if (dir) {
    const path = join(dir, name, "stack.toml");
    if (existsSync(path)) raw = await readFile(path, "utf-8");
  } else if (Object.hasOwn(BUILTIN_TEMPLATES, name)) {
    raw = BUILTIN_TEMPLATES[name];
  }
  return raw === undefined ? undefined : (parseToml(raw) as unknown as StackConfig);
}
