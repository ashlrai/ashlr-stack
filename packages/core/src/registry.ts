import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { CONFIG_FILENAME, hasConfig, readConfig, resolveConfigPath } from "./config.ts";
import { fsError } from "./errors.ts";
import { readJsonFile, writeJsonFile } from "./json-file.ts";

/**
 * Machine-global registry of every Stack-enabled project this user has
 * touched. Lives at ~/.stack/projects.json and is the backbone of cross-project
 * commands like `stack projects list` and `stack doctor --all`.
 *
 * Auto-maintained: every write of .stack.toml (via writeConfig) calls
 * `registerProject(cwd)`. Paths that no longer exist get pruned on next read.
 */

export interface RegistryEntry {
  /** Absolute canonical path to the project root (where .stack.toml lives). */
  path: string;
  /** Derived from the directory basename. */
  name: string;
  /** project_id from .stack.local.toml. */
  project_id: string;
  /** Template (if any) the project was seeded from. */
  template?: string;
  /** Service names in this project. */
  services: string[];
  /** Last time Stack touched this entry, ISO timestamp. */
  last_seen: string;
}

interface RegistryFile {
  version: "1";
  projects: RegistryEntry[];
}

export function registryPath(): string {
  const base = process.env.STACK_REGISTRY_DIR ?? resolve(homedir(), ".stack");
  return resolve(base, "projects.json");
}

/**
 * The registry is a cache Stack rebuilds as projects are touched, so anything
 * unreadable in it is dropped, not reported: a file that is not JSON, a
 * `projects` that is not a list, or an entry without the fields every reader
 * relies on (a hand edit, or a file from an older Stack).
 */
async function readRegistryRaw(): Promise<RegistryFile> {
  const path = registryPath();
  if (!existsSync(path)) return { version: "1", projects: [] };
  try {
    const parsed = await readJsonFile<{ projects?: unknown }>(path);
    const projects = Array.isArray(parsed?.projects) ? parsed.projects.filter(isEntry) : [];
    return { version: "1", projects };
  } catch {
    return { version: "1", projects: [] };
  }
}

function isEntry(value: unknown): value is RegistryEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<RegistryEntry>;
  return (
    typeof entry.path === "string" &&
    typeof entry.name === "string" &&
    Array.isArray(entry.services)
  );
}

async function writeRegistryRaw(file: RegistryFile): Promise<void> {
  const path = registryPath();
  try {
    await writeJsonFile(path, file);
  } catch (err) {
    throw fsError("REGISTRY_UNWRITABLE", "write", path, err);
  }
}

export async function registerProject(cwd: string): Promise<RegistryEntry | undefined> {
  const path = resolve(cwd);
  if (!hasConfig(path)) return undefined;
  const config = await readConfig(path);
  const entry: RegistryEntry = {
    path,
    name: basename(path),
    project_id: config.stack.project_id,
    template: config.stack.template,
    services: Object.keys(config.services),
    last_seen: new Date().toISOString(),
  };
  const file = await readRegistryRaw();
  const filtered = file.projects.filter((p) => p.path !== path);
  filtered.push(entry);
  filtered.sort((a, b) => a.name.localeCompare(b.name));
  await writeRegistryRaw({ version: "1", projects: filtered });
  return entry;
}

/** Drop `path` from the registry. Returns false (and writes nothing) when it was not registered. */
export async function unregisterProject(path: string): Promise<boolean> {
  const resolved = resolve(path);
  const file = await readRegistryRaw();
  const kept = file.projects.filter((p) => p.path !== resolved);
  if (kept.length === file.projects.length) return false;
  await writeRegistryRaw({ version: "1", projects: kept });
  return true;
}

export async function listProjects(opts: { prune?: boolean } = {}): Promise<RegistryEntry[]> {
  const file = await readRegistryRaw();
  if (opts.prune === false) return file.projects;
  // Drop entries whose .stack.toml has been deleted.
  const alive = file.projects.filter((p) => existsSync(resolveConfigPath(p.path)));
  if (alive.length !== file.projects.length) {
    await writeRegistryRaw({ version: "1", projects: alive });
  }
  return alive;
}

/**
 * Every project that answers to `name`: the exact matches when there are any,
 * else the case-insensitive ones. Names come from directory basenames, so two
 * checkouts (or git worktrees) of one repo share a name; callers must not
 * silently pick one of them.
 */
export async function findProjectsByName(name: string): Promise<RegistryEntry[]> {
  const projects = await listProjects();
  const exact = projects.filter((p) => p.name === name);
  if (exact.length > 0) return exact;
  return projects.filter((p) => p.name.toLowerCase() === name.toLowerCase());
}

export async function findProjectByName(name: string): Promise<RegistryEntry | undefined> {
  return (await findProjectsByName(name))[0];
}

export function configFilename(): string {
  return CONFIG_FILENAME;
}
