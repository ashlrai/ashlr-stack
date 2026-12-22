import { existsSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  type TomlTable,
  type TomlValue,
  parse as parseToml,
  stringify as stringifyToml,
} from "smol-toml";
import { ConfigInvalidError, ConfigNotFoundError, StackError, fsError } from "./errors.ts";

/**
 * Stack config is split across two files:
 *
 * - `.stack.toml`        (committed) — SHAPE. Services that define this stack,
 *   their canonical secret slot names, and which MCP servers to wire up.
 *   Safe to share via git.
 *
 * - `.stack.local.toml`  (gitignored) — INSTANCE. Per-developer IDs, timestamps,
 *   provider-side resource refs. Auto-added to .gitignore on first write.
 *
 * Callers work with the merged `StackConfig` shape; `readConfig` combines the
 * two files and `writeConfig` splits writes back out. Legacy single-file
 * `.stack.toml` (with instance fields) is read transparently and migrated on
 * the next write.
 */

export const CONFIG_FILENAME = ".stack.toml";
export const LOCAL_FILENAME = ".stack.local.toml";
export const CONFIG_VERSION = "1";
/** `created_at` of a service that was never provisioned here (shape-only checkout, template stub). */
export const UNPROVISIONED_CREATED_AT = "1970-01-01T00:00:00Z";

export interface StackRoot {
  version: string;
  project_id: string;
  template?: string;
}

export interface ServiceEntry {
  provider: string;
  /** Provider-side resource id (project_ref, project_id, app name, etc.). INSTANCE. */
  resource_id?: string;
  /** Region. Lives in INSTANCE — can differ per developer if they clone + re-provision. */
  region?: string;
  /** Names of secrets stored in Phantom that belong to this service. SHAPE. */
  secrets: string[];
  /** Name of the MCP server entry in .mcp.json, if any. SHAPE. */
  mcp?: string;
  /** Freeform provider-specific fields. INSTANCE. */
  meta?: Record<string, unknown>;
  /** INSTANCE. */
  created_at: string;
  /** INSTANCE. */
  created_by?: string;
}

export interface EnvironmentEntry {
  name: string;
  default?: boolean;
  overrides?: Record<string, string>;
}

export interface StackConfig {
  stack: StackRoot;
  services: Record<string, ServiceEntry>;
  environments: EnvironmentEntry[];
}

export function emptyConfig(template?: string): StackConfig {
  return {
    stack: {
      version: CONFIG_VERSION,
      project_id: randomProjectId(),
      ...(template ? { template } : {}),
    },
    services: {},
    environments: [{ name: "dev", default: true }],
  };
}

/**
 * Mint a project id (`stk_` + 12 hex). The id is a non-secret label, so it uses
 * Math.random: the first `crypto.getRandomValues` call initialises WebCrypto,
 * which costs ~4 ms on Node, and readConfig mints a fallback id on every read
 * of a project that has no .stack.local.toml (list, status, env, ...).
 */
export function randomProjectId(): string {
  let hex = "";
  for (let i = 0; i < 6; i++)
    hex += Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, "0");
  return `stk_${hex}`;
}

export function resolveConfigPath(cwd: string = process.cwd()): string {
  return resolve(join(cwd, CONFIG_FILENAME));
}

export function resolveLocalConfigPath(cwd: string = process.cwd()): string {
  return resolve(join(cwd, LOCAL_FILENAME));
}

export function hasConfig(cwd: string = process.cwd()): boolean {
  return existsSync(resolveConfigPath(cwd));
}

// ---------------------------------------------------------------------------
// Committed shape & local instance fragments
// ---------------------------------------------------------------------------

type ShapeServiceEntry = {
  provider: string;
  secrets: string[];
  mcp?: string;
};

type ShapeFile = {
  stack: { version: string; template?: string };
  services: Record<string, ShapeServiceEntry>;
  environments: EnvironmentEntry[];
};

type InstanceServiceEntry = {
  resource_id?: string;
  region?: string;
  meta?: Record<string, unknown>;
  created_at?: string;
  created_by?: string;
};

type InstanceFile = {
  stack: { project_id?: string };
  services: Record<string, InstanceServiceEntry>;
};

// ---------------------------------------------------------------------------
// Read: merge the two files (or migrate a legacy single file)
// ---------------------------------------------------------------------------

export async function readConfig(cwd: string = process.cwd()): Promise<StackConfig> {
  const shapePath = resolveConfigPath(cwd);
  const localPath = resolveLocalConfigPath(cwd);
  if (!existsSync(shapePath)) throw new ConfigNotFoundError(shapePath);

  const rawShape = await readTomlFile(shapePath);

  // Detect legacy single-file config — if the top file carries instance fields
  // (project_id at root, or created_at / resource_id inside services), treat it as merged.
  if (isLegacyConfig(rawShape)) return normalizeLegacy(rawShape);

  const rawInstance: TomlTable = existsSync(localPath) ? await readTomlFile(localPath) : {};

  return merge(parseShapeFile(rawShape), parseInstanceFile(rawInstance));
}

async function readTomlFile(path: string): Promise<TomlTable> {
  let text: string;
  try {
    text = await readFile(path, "utf-8");
  } catch (err) {
    throw fsError("CONFIG_UNREADABLE", "read", path, err);
  }
  let raw: TomlTable;
  try {
    raw = parseToml(text);
  } catch (err) {
    throw new ConfigInvalidError(path, err);
  }
  checkShape(path, raw);
  return raw;
}

const SERVICE_STRINGS = ["provider", "mcp", "resource_id", "region", "created_at", "created_by"];

/**
 * Refuse a config whose TOML parses but whose fields have the wrong type
 * (`secrets = "X"`, `resource_id = 123`, `services = "x"`). Reading such a
 * field as absent hid the service's secrets from every command, and the next
 * write then dropped it from the file. The message names the key and the
 * spelling Stack expects, and never echoes the value: a secret pasted where a
 * name belongs must not reach a log. Unknown keys are left alone.
 */
function checkShape(path: string, raw: TomlTable): void {
  const fail = (key: string, expected: string, actual: TomlValue, fix: string): never => {
    throw new StackError(
      "CONFIG_INVALID",
      `${path}: \`${key}\` must be ${expected}, but it is ${describeToml(actual)}. ${fix}, then retry.`,
      { hint: false },
    );
  };
  const strings = (table: TomlTable, prefix: string, keys: string[]) => {
    for (const key of keys) {
      const value = getOwn(table, key);
      if (value === undefined || typeof value === "string") continue;
      fail(
        `${prefix}.${key}`,
        "a string",
        value,
        typeof value === "object"
          ? `Write it as \`${key} = "<value>"\``
          : `Put the value in quotes (\`${key} = "<value>"\`)`,
      );
    }
  };

  const stack = getOwn(raw, "stack");
  if (stack !== undefined) {
    if (!isTomlTable(stack))
      fail("stack", "a table", stack, 'Write it as a `[stack]` section holding `version = "1"`');
    else strings(stack, "stack", ["version", "template", "project_id"]);
  }

  const services = getOwn(raw, "services");
  const serviceFix = (name: string) =>
    `Write each service as a \`[services.${name}]\` section holding \`provider = "<provider>"\`, or delete the line and run \`stack add <provider>\``;
  if (services !== undefined && !isTomlTable(services))
    fail("services", "a table of services", services, serviceFix("<name>"));
  for (const [name, entry] of Object.entries(getOwnTable(raw, "services") ?? {})) {
    const prefix = `services.${name}`;
    if (!isTomlTable(entry)) {
      fail(prefix, "a table", entry, serviceFix(name));
      continue;
    }
    strings(entry, prefix, SERVICE_STRINGS);
    const secrets = getOwn(entry, "secrets");
    if (secrets !== undefined && !isStringArray(secrets))
      fail(
        `${prefix}.secrets`,
        "a list of secret names",
        secrets,
        'Write it as `secrets = ["NAME_ONE", "NAME_TWO"]`',
      );
    const meta = getOwn(entry, "meta");
    if (meta !== undefined && !isTomlTable(meta))
      fail(`${prefix}.meta`, "a table", meta, `Write it as a \`[${prefix}.meta]\` section`);
  }

  const environments = getOwn(raw, "environments");
  if (environments === undefined) return;
  const envFix = 'Write each one as an `[[environments]]` section holding `name = "<name>"`';
  if (!Array.isArray(environments)) {
    fail("environments", "a list of environments", environments, envFix);
    return;
  }
  for (const [index, item] of environments.entries()) {
    const prefix = `environments[${index}]`;
    if (!isTomlTable(item)) {
      fail(prefix, "a table", item, envFix);
      continue;
    }
    const name = getOwn(item, "name");
    if (name === undefined)
      throw new StackError(
        "CONFIG_INVALID",
        `${path}: \`${prefix}\` has no \`name\`. Add \`name = "<name>"\` to that \`[[environments]]\` section, then retry.`,
        { hint: false },
      );
    strings(item, prefix, ["name"]);
    const isDefault = getOwn(item, "default");
    if (isDefault !== undefined && typeof isDefault !== "boolean")
      fail(
        `${prefix}.default`,
        "true or false",
        isDefault,
        "Write it as `default = true` or `default = false`, without quotes",
      );
    const overrides = getOwn(item, "overrides");
    if (overrides === undefined) continue;
    if (!isTomlTable(overrides)) {
      fail(
        `${prefix}.overrides`,
        "a table",
        overrides,
        'Write it as `overrides = { NAME = "<value>" }`',
      );
      continue;
    }
    strings(overrides, `${prefix}.overrides`, Object.keys(overrides));
  }
}

function isStringArray(value: TomlValue): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** The kind of a TOML value, for an error message. Never the value itself. */
function describeToml(value: TomlValue): string {
  if (typeof value === "string") return "a string";
  if (typeof value === "boolean") return "a boolean";
  if (typeof value === "number" || typeof value === "bigint") return "a number";
  if (value instanceof Date) return "a date";
  if (!Array.isArray(value)) return "a table";
  return value.every((item) => typeof item === "string")
    ? "a list of strings"
    : "a list with a non-string item";
}

// ---------------------------------------------------------------------------
// Write: split and route to the two files, auto-gitignore the local one
// ---------------------------------------------------------------------------

export async function writeConfig(config: StackConfig, cwd: string = process.cwd()): Promise<void> {
  const { shape, instance } = split(config);

  const shapePath = resolveConfigPath(cwd);
  const shapeHeader =
    "# Ashlr Stack — committed shape. Defines which services this project uses.\n" +
    "# Safe to share in git; secret *values* live in Phantom, not here.\n";
  try {
    await writeFile(shapePath, shapeHeader + stringifyToml(shape), "utf-8");
  } catch (err) {
    throw fsError("CONFIG_UNWRITABLE", "write", shapePath, err);
  }

  const localPath = resolveLocalConfigPath(cwd);
  const instanceHeader = "# Ashlr Stack — local instance data. Auto-generated; do not commit.\n";
  try {
    await writeFile(localPath, instanceHeader + stringifyToml(instance), "utf-8");
  } catch (err) {
    throw fsError("CONFIG_UNWRITABLE", "write", localPath, err);
  }

  await ensureGitignored(cwd);

  // Best-effort: auto-register the project in the global registry. Failures
  // here (e.g. a read-only home dir) must not break the write itself.
  try {
    const { registerProject } = await import("./entry-registry.ts");
    await registerProject(cwd);
  } catch {
    /* swallow */
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The service named `name`, or undefined. An own-property lookup, so a name
 * like `constructor` or `toString` that is not configured is not mistaken for
 * an inherited Object.prototype member.
 */
export function getService(config: StackConfig, name: string): ServiceEntry | undefined {
  return Object.hasOwn(config.services, name) ? config.services[name] : undefined;
}

/**
 * The name of the service that uses `provider`: the service named after it,
 * else the first whose `provider` field is it (`[services.db]` with
 * `provider = "supabase"`). Commands that take a provider name look the
 * service up here, so a renamed service is found instead of duplicated.
 */
export function serviceNameForProvider(config: StackConfig, provider: string): string | undefined {
  if (Object.hasOwn(config.services, provider)) return provider;
  return Object.keys(config.services).find((name) => config.services[name].provider === provider);
}

function setOwnProperty<T>(target: Record<string, T>, key: string, value: T): void {
  // Keys are data, including __proto__; never invoke prototype setters.
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function isTomlTable(value: TomlValue | undefined): value is TomlTable {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date)
  );
}

function getOwn(table: TomlTable | undefined, key: string): TomlValue | undefined {
  return table && Object.hasOwn(table, key) ? table[key] : undefined;
}

function getOwnTable(table: TomlTable | undefined, key: string): TomlTable | undefined {
  const value = getOwn(table, key);
  return isTomlTable(value) ? value : undefined;
}

function getOwnString(table: TomlTable | undefined, key: string): string | undefined {
  const value = getOwn(table, key);
  return typeof value === "string" ? value : undefined;
}

function getOwnBoolean(table: TomlTable | undefined, key: string): boolean | undefined {
  const value = getOwn(table, key);
  return typeof value === "boolean" ? value : undefined;
}

function getOwnStringArray(table: TomlTable | undefined, key: string): string[] | undefined {
  const value = getOwn(table, key);
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

function getOwnStringRecord(
  table: TomlTable | undefined,
  key: string,
): Record<string, string> | undefined {
  const recordTable = getOwnTable(table, key);
  if (!recordTable) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(recordTable)) {
    if (typeof v === "string") setOwnProperty(out, k, v);
  }
  return out;
}

function isLegacyConfig(raw: TomlTable): boolean {
  const stack = getOwnTable(raw, "stack");
  if (getOwn(stack, "project_id") !== undefined) return true;
  const services = getOwnTable(raw, "services");
  if (!services) return false;
  return Object.values(services).some(
    (entry) =>
      isTomlTable(entry) &&
      (getOwn(entry, "created_at") !== undefined || getOwn(entry, "resource_id") !== undefined),
  );
}

function parseEnvironments(raw: TomlTable): EnvironmentEntry[] | undefined {
  const value = getOwn(raw, "environments");
  if (!Array.isArray(value)) return undefined;
  const out: EnvironmentEntry[] = [];
  for (const item of value) {
    if (!isTomlTable(item)) continue;
    const name = getOwnString(item, "name");
    if (name === undefined) continue;
    const isDefault = getOwnBoolean(item, "default");
    const overrides = getOwnStringRecord(item, "overrides");
    out.push({
      name,
      ...(isDefault !== undefined ? { default: isDefault } : {}),
      ...(overrides !== undefined ? { overrides } : {}),
    });
  }
  return out;
}

function parseShapeFile(raw: TomlTable): ShapeFile {
  const rawStack = getOwnTable(raw, "stack");
  const template = getOwnString(rawStack, "template");
  const services: Record<string, ShapeServiceEntry> = {};
  const rawServices = getOwnTable(raw, "services");
  if (rawServices) {
    for (const [name, rawEntry] of Object.entries(rawServices)) {
      if (!isTomlTable(rawEntry)) continue;
      const mcp = getOwnString(rawEntry, "mcp");
      setOwnProperty(services, name, {
        provider: getOwnString(rawEntry, "provider") ?? name,
        secrets: getOwnStringArray(rawEntry, "secrets") ?? [],
        ...(mcp ? { mcp } : {}),
      });
    }
  }
  return {
    stack: {
      version: getOwnString(rawStack, "version") ?? CONFIG_VERSION,
      ...(template ? { template } : {}),
    },
    services,
    environments: parseEnvironments(raw) ?? [],
  };
}

function parseInstanceFile(raw: TomlTable): InstanceFile {
  const rawStack = getOwnTable(raw, "stack");
  const projectId = getOwnString(rawStack, "project_id");
  const services: Record<string, InstanceServiceEntry> = {};
  const rawServices = getOwnTable(raw, "services");
  if (rawServices) {
    for (const [name, rawEntry] of Object.entries(rawServices)) {
      if (!isTomlTable(rawEntry)) continue;
      const inst: InstanceServiceEntry = {};
      const resourceId = getOwnString(rawEntry, "resource_id");
      const region = getOwnString(rawEntry, "region");
      const meta = getOwnTable(rawEntry, "meta");
      const createdAt = getOwnString(rawEntry, "created_at");
      const createdBy = getOwnString(rawEntry, "created_by");
      if (resourceId) inst.resource_id = resourceId;
      if (region) inst.region = region;
      if (meta) inst.meta = meta;
      if (createdAt !== undefined) inst.created_at = createdAt;
      if (createdBy) inst.created_by = createdBy;
      setOwnProperty(services, name, inst);
    }
  }
  return {
    stack: projectId !== undefined ? { project_id: projectId } : {},
    services,
  };
}

function split(config: StackConfig): { shape: ShapeFile; instance: InstanceFile } {
  const shape: ShapeFile = {
    stack: {
      version: config.stack.version,
      ...(config.stack.template ? { template: config.stack.template } : {}),
    },
    services: {},
    environments: config.environments,
  };
  const instance: InstanceFile = {
    stack: { project_id: config.stack.project_id },
    services: {},
  };
  for (const [name, entry] of Object.entries(config.services)) {
    setOwnProperty(shape.services, name, {
      provider: entry.provider,
      secrets: entry.secrets,
      ...(entry.mcp ? { mcp: entry.mcp } : {}),
    });
    const inst: InstanceServiceEntry = {};
    if (entry.resource_id) inst.resource_id = entry.resource_id;
    if (entry.region) inst.region = entry.region;
    if (entry.meta) inst.meta = entry.meta;
    if (entry.created_at) inst.created_at = entry.created_at;
    if (entry.created_by) inst.created_by = entry.created_by;
    if (Object.keys(inst).length > 0) setOwnProperty(instance.services, name, inst);
  }
  return { shape, instance };
}

function merge(shape: ShapeFile, instance: InstanceFile): StackConfig {
  const services: Record<string, ServiceEntry> = {};
  for (const [name, s] of Object.entries(shape.services)) {
    const i: InstanceServiceEntry =
      (Object.hasOwn(instance.services, name) ? instance.services[name] : undefined) ?? {};
    setOwnProperty(services, name, {
      provider: s.provider,
      secrets: s.secrets,
      ...(s.mcp ? { mcp: s.mcp } : {}),
      ...(i.resource_id ? { resource_id: i.resource_id } : {}),
      ...(i.region ? { region: i.region } : {}),
      ...(i.meta ? { meta: i.meta } : {}),
      created_at: i.created_at ?? UNPROVISIONED_CREATED_AT,
      ...(i.created_by ? { created_by: i.created_by } : {}),
    });
  }
  return {
    stack: {
      version: shape.stack.version,
      project_id: instance.stack.project_id ?? randomProjectId(),
      ...(shape.stack.template ? { template: shape.stack.template } : {}),
    },
    services,
    environments:
      shape.environments.length > 0 ? shape.environments : [{ name: "dev", default: true }],
  };
}

function normalizeLegacy(raw: TomlTable): StackConfig {
  const stackField = getOwnTable(raw, "stack");
  const template = getOwnString(stackField, "template");
  const environments = parseEnvironments(raw) ?? [{ name: "dev", default: true }];
  const out: StackConfig = {
    stack: {
      version: getOwnString(stackField, "version") ?? CONFIG_VERSION,
      project_id: getOwnString(stackField, "project_id") ?? randomProjectId(),
      ...(template !== undefined ? { template } : {}),
    },
    services: {},
    environments,
  };
  const rawServices = getOwnTable(raw, "services");
  if (rawServices) {
    for (const [name, rawEntry] of Object.entries(rawServices)) {
      if (!isTomlTable(rawEntry)) continue;
      const mcp = getOwnString(rawEntry, "mcp");
      const resourceId = getOwnString(rawEntry, "resource_id");
      const region = getOwnString(rawEntry, "region");
      const meta = getOwnTable(rawEntry, "meta");
      const createdBy = getOwnString(rawEntry, "created_by");
      setOwnProperty(out.services, name, {
        provider: getOwnString(rawEntry, "provider") ?? name,
        secrets: getOwnStringArray(rawEntry, "secrets") ?? [],
        ...(mcp !== undefined ? { mcp } : {}),
        ...(resourceId !== undefined ? { resource_id: resourceId } : {}),
        ...(region !== undefined ? { region } : {}),
        ...(meta ? { meta } : {}),
        created_at: getOwnString(rawEntry, "created_at") ?? new Date().toISOString(),
        ...(createdBy !== undefined ? { created_by: createdBy } : {}),
      });
    }
  }
  return out;
}

async function ensureGitignored(cwd: string): Promise<void> {
  const gitignorePath = join(cwd, ".gitignore");
  const needle = LOCAL_FILENAME;
  try {
    if (!existsSync(gitignorePath)) {
      await writeFile(gitignorePath, `# Ashlr Stack\n${needle}\n.mcp.json.local\n`, "utf-8");
      return;
    }
    const current = await readFile(gitignorePath, "utf-8");
    if (current.split(/\r?\n/).some((line) => line.trim() === needle)) return;
    const sep = current.endsWith("\n") ? "" : "\n";
    await appendFile(gitignorePath, `${sep}# Ashlr Stack\n${needle}\n`, "utf-8");
  } catch (err) {
    throw fsError("CONFIG_UNWRITABLE", "write", gitignorePath, err);
  }
}
