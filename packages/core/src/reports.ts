/**
 * Shared machine-readable report builders.
 *
 * The `stack providers --json`, `stack templates list --json`,
 * `stack recommend --json`, `stack list --json`, `stack deps --json` and
 * `stack projects list --json` payloads are built here so the CLI commands
 * and the MCP server's in-process catalog path emit the exact same shapes.
 * Fields may be added but existing ones must not change meaning.
 */
import { type RetrievalHit, retrieve } from "./ai/catalog-index.ts";
import { type RecommendOutput, formatRecommendOutput } from "./ai/recommend-output.ts";
import { PROVIDERS_REF, PROVIDER_CATEGORIES, type ProviderRef } from "./catalog.ts";
import type { StackConfig } from "./config.ts";
import { closestName } from "./errors.ts";
import { getProvider, listProviderNames } from "./providers/index.ts";

// ── providers ────────────────────────────────────────────────────────────────

export interface ProviderRow {
  name: string;
  displayName: string;
  category: string;
  authKind: string;
  docs: string | null;
}

/**
 * Stable machine shape for `stack providers --json`. Fields may be added but
 * existing ones must not change meaning. `total` counts registry names, so a
 * registry provider with no catalog metadata is listed in `unavailable`
 * instead of `providers`. With `--category`, `category` names it and `total`
 * counts the providers in that category; `unavailable` still lists every
 * unlistable name, since one without catalog data has no known category.
 */
export interface ProvidersReport {
  schema: "ashlr.stack.providers/v1";
  category: string | null;
  total: number;
  providers: ProviderRow[];
  unavailable: string[];
}

/** Provider modules name their category in lower case ("database"). */
export const PROVIDER_CATEGORY_NAMES: string[] = PROVIDER_CATEGORIES.map((c) => c.toLowerCase());

/** The provider category matching `input` in any case, or null. */
export function resolveProviderCategory(input: string): string | null {
  const wanted = input.trim().toLowerCase();
  return PROVIDER_CATEGORY_NAMES.find((c) => c === wanted) ?? null;
}

export function unknownCategoryMessage(input: string): string {
  const near = closestName(input.trim(), PROVIDER_CATEGORY_NAMES);
  return `Unknown category "${input}".${near ? ` Did you mean ${near}?` : ""} Use one of: ${PROVIDER_CATEGORY_NAMES.join(", ")}. Run \`stack providers\` to see each provider's category.`;
}

export async function buildProvidersReport(category?: string): Promise<ProvidersReport> {
  const names = listProviderNames();
  const catalog = new Map(PROVIDERS_REF.map((p) => [p.name, p]));
  const providers: ProviderRow[] = [];
  const unavailable: string[] = [];
  // Rows need only metadata the static catalog declares, so no provider
  // adapter module is loaded: importing one pulls in its network/auth stack
  // on a read-only path. A registry name with no catalog entry cannot produce
  // a row — that is what `unavailable` reports.
  for (const name of names) {
    const p = catalog.get(name);
    if (!p) {
      unavailable.push(name);
      continue;
    }
    const rowCategory = p.category.toLowerCase();
    if (category && rowCategory !== category) continue;
    providers.push({
      name: p.name,
      displayName: p.displayName,
      category: rowCategory,
      authKind: p.authKind,
      docs: p.docs,
    });
  }
  return {
    schema: "ashlr.stack.providers/v1",
    category: category ?? null,
    total: category ? providers.length : names.length,
    providers,
    unavailable,
  };
}

// ── templates ────────────────────────────────────────────────────────────────

/**
 * Stable machine shape for `stack templates list --json`. Fields may be added
 * but existing ones must not change meaning. Secret *names* only.
 */
export interface TemplatesReport {
  schema: "ashlr.stack.templates/v1";
  total: number;
  templates: Array<{
    name: string;
    services: Array<{ name: string; provider: string; secrets: string[]; mcp: string | null }>;
  }>;
}

export async function buildTemplatesReport(): Promise<TemplatesReport> {
  // The templates chain (smol-toml + templates.generated) is only needed here;
  // loading it lazily keeps it off the providers/recommend paths.
  const { listTemplates, loadTemplate } = await import("./templates.ts");
  const templates: TemplatesReport["templates"] = [];
  for (const name of listTemplates()) {
    const template = await loadTemplate(name);
    templates.push({
      name,
      services: Object.entries(template?.services ?? {}).map(([service, spec]) => ({
        name: service,
        provider: spec.provider ?? service,
        secrets: [...(spec.secrets ?? [])],
        mcp: spec.mcp ?? null,
      })),
    });
  }
  return { schema: "ashlr.stack.templates/v1", total: templates.length, templates };
}

// ── recommend ────────────────────────────────────────────────────────────────

export {
  type RecommendOutput,
  type RecommendOutputHit,
  recommendGuidance,
  toRecommendOutputHit,
} from "./ai/recommend-output.ts";

export type RecommendReport =
  | {
      ok: true;
      query: string;
      k: number;
      categories: ProviderRef["category"][] | undefined;
      hits: RetrievalHit[];
      output: RecommendOutput;
    }
  | { ok: false; reason: "query"; output: RecommendOutput }
  | { ok: false; reason: "k" | "category"; message: string };

/**
 * Validate the `stack recommend` inputs and build the `--json` payload.
 * `k` arrives as the string citty parsed (or `String(number)` from the MCP
 * server, which passes `--k=<n>`); `rawArgs` is forwarded by the CLI only so
 * `stack recommend --k -1` names the typed `-1` in the error.
 */
export function buildRecommendReport(opts: {
  query: string;
  k?: string;
  category?: string;
  rawArgs?: string[];
}): RecommendReport {
  const query = opts.query.trim();
  if (!query) {
    return {
      ok: false,
      reason: "query",
      output: {
        query: "",
        hits: [],
        byCategory: {},
        guidance: 'Provide a query: stack recommend "what you\'re building".',
      },
    };
  }
  const rawArgs = opts.rawArgs ?? [];
  const k = opts.k === undefined ? 6 : Number(opts.k.trim());
  if (!Number.isInteger(k) || k < 1) {
    // citty reads the "-1" of `--k -1` as a short option, so k arrives
    // empty; name the value that was typed instead of "no value".
    const after = rawArgs[rawArgs.indexOf("--k") + 1];
    const typed =
      opts.k === "" && rawArgs.includes("--k") && after && /^-\d/.test(after)
        ? after
        : (opts.k ?? "");
    const given = typed === "" ? "--k with no value" : `--k "${typed}"`;
    return {
      ok: false,
      reason: "k",
      message: `Invalid ${given}. Use a whole number of results, 1 or more (default 6).`,
    };
  }
  let categories: ProviderRef["category"][] | undefined;
  if (opts.category) {
    const wanted = opts.category.trim().toLowerCase();
    const match = PROVIDER_CATEGORIES.find((c) => c.toLowerCase() === wanted);
    if (!match) {
      return {
        ok: false,
        reason: "category",
        message: `Unknown category "${opts.category}". Use one of: ${PROVIDER_CATEGORIES.join(", ")}`,
      };
    }
    categories = [match];
  }
  const hits = retrieve(query, { k, categories });
  const output = formatRecommendOutput(query, hits);
  return { ok: true, query, k, categories, hits, output };
}

// ── list ─────────────────────────────────────────────────────────────────────

/**
 * The per-service record in the `ashlr.stack.list/v1` and
 * `ashlr.stack.status/v1` machine reports. Both commands must emit identical
 * service objects — fields may be added but existing ones must not change
 * meaning. Secret *names* only, never values.
 */
export interface ServiceReportEntry {
  name: string;
  provider: string;
  resource_id: string | null;
  region: string | null;
  secrets: string[];
  mcp: string | null;
}

/** Normalize a config's services map into the stable report shape. */
export function serviceReportEntries(config: StackConfig | undefined): ServiceReportEntry[] {
  return Object.entries(config?.services ?? {}).map(([name, entry]) => ({
    name,
    provider: entry.provider,
    resource_id: entry.resource_id ?? null,
    region: entry.region ?? null,
    secrets: [...(entry.secrets ?? [])],
    mcp: entry.mcp ?? null,
  }));
}

/**
 * Stable machine shape for `stack list --json`. Fields may be added but
 * existing ones must not change meaning. Secret *names* only, never values.
 */
export interface ListReport {
  schema: "ashlr.stack.list/v1";
  project_id: string | null;
  template: string | null;
  services: ServiceReportEntry[];
}

export function buildListReport(config: StackConfig): ListReport {
  return {
    schema: "ashlr.stack.list/v1",
    project_id: config.stack.project_id ?? null,
    template: config.stack.template ?? null,
    services: serviceReportEntries(config),
  };
}

// ── deps ────────────────────────────────────────────────────────────────────

/**
 * Stable machine shape for `stack deps --json`. Fields may be added but
 * existing ones must not change meaning. Secret *names* only, never values.
 * Services whose provider is not in the registry are listed in `unresolved`
 * (the human graph omits them) but still count toward `totals`.
 */
export interface DepsReport {
  schema: "ashlr.stack.deps/v1";
  project_id: string | null;
  template: string | null;
  categories: Array<{
    category: string;
    services: Array<{
      name: string;
      provider: string;
      displayName: string;
      secrets: string[];
      mcp: string | null;
    }>;
  }>;
  unresolved: string[];
  totals: { services: number; secrets: number; mcp: number };
}

export async function buildDepsReport(config: StackConfig): Promise<DepsReport> {
  // getProvider loads each adapter lazily, so only configured services pay.
  const services = Object.entries(config.services);
  const byCategory = new Map<string, DepsReport["categories"][number]["services"]>();
  const unresolved: string[] = [];
  for (const [name, entry] of services) {
    try {
      const p = await getProvider(entry.provider);
      const list = byCategory.get(p.category) ?? [];
      list.push({
        name,
        provider: entry.provider,
        displayName: p.displayName,
        secrets: [...(entry.secrets ?? [])],
        mcp: entry.mcp ?? null,
      });
      byCategory.set(p.category, list);
    } catch {
      unresolved.push(name);
    }
  }
  return {
    schema: "ashlr.stack.deps/v1",
    project_id: config.stack.project_id ?? null,
    template: config.stack.template ?? null,
    categories: [...byCategory.keys()]
      .sort()
      .map((category) => ({ category, services: byCategory.get(category) ?? [] })),
    unresolved,
    totals: {
      services: services.length,
      secrets: services.reduce((acc, [, e]) => acc + (e.secrets?.length ?? 0), 0),
      mcp: services.filter(([, e]) => e.mcp).length,
    },
  };
}

// ── projects ────────────────────────────────────────────────────────────────

/**
 * Stable machine shape for `stack projects list --json`. Fields may be added
 * but existing ones must not change meaning.
 */
export interface ProjectsReport {
  schema: "ashlr.stack.projects/v1";
  total: number;
  projects: Array<{
    name: string;
    path: string;
    project_id: string;
    template: string | null;
    services: string[];
    last_seen: string;
  }>;
}

export async function buildProjectsReport(): Promise<ProjectsReport> {
  // The registry is only needed here; a lazy import keeps it off the
  // providers/recommend paths.
  const { listProjects } = await import("./registry.ts");
  const projects = (await listProjects()).map((p) => ({
    name: p.name,
    path: p.path,
    project_id: p.project_id,
    template: p.template ?? null,
    services: [...p.services],
    last_seen: p.last_seen,
  }));
  return { schema: "ashlr.stack.projects/v1", total: projects.length, projects };
}

// ── env (vault inventory) ───────────────────────────────────────────────────

export const PHANTOM_MISSING_FOR_ENV =
  "Phantom is not installed, so Stack cannot read the vault. Install it with `brew install ashlrai/phantom/phantom`, then retry.";

/**
 * `stack env show --json` / `stack env diff --json` as one result: either the
 * report (`exitCode` 1 when `env diff` found missing secrets) or `{ error }`
 * with exit 1. Secret *names* only, never values. The CLI commands and the
 * MCP server's in-process path both call this, so they cannot drift.
 */
export interface EnvJsonResult {
  payload: Record<string, unknown>;
  exitCode: 0 | 1;
}

export async function buildEnvJson(opts: {
  kind: "show" | "diff";
  env?: string;
  cwd?: string;
}): Promise<EnvJsonResult> {
  const fail = (error: string): EnvJsonResult => ({ payload: { error }, exitCode: 1 });
  try {
    const { __resetPhantomCache, isPhantomInstalled, listSecrets } = await import("./phantom.ts");
    if (!(await isPhantomInstalled())) {
      // The MCP server is long-lived: forget the negative answer so a Phantom
      // installed after this call is found by the retry (a CLI run exits anyway).
      __resetPhantomCache();
      return fail(PHANTOM_MISSING_FOR_ENV);
    }
    const { readConfig } = await import("./config.ts");
    const config = await readConfig(opts.cwd);
    const vaultKeys = new Set(await listSecrets(opts.cwd));
    const declared = [...new Set(Object.values(config.services).flatMap((e) => e.secrets))];
    if (opts.kind === "show") {
      return {
        exitCode: 0,
        payload: {
          schema: "ashlr.stack.env/v1",
          env: opts.env ?? "dev",
          services: Object.entries(config.services).map(([name, entry]) => ({
            name,
            secrets: entry.secrets.map((s) => ({ name: s, in_vault: vaultKeys.has(s) })),
          })),
          missing: declared.filter((k) => !vaultKeys.has(k)).sort(),
          orphans: [...vaultKeys].filter((k) => !declared.includes(k)).sort(),
          totals: { declared: declared.length, in_vault: vaultKeys.size },
        },
      };
    }
    const missing = Object.entries(config.services).flatMap(([service, entry]) =>
      entry.secrets.filter((name) => !vaultKeys.has(name)).map((name) => ({ name, service })),
    );
    return {
      exitCode: missing.length === 0 ? 0 : 1,
      payload: {
        schema: "ashlr.stack.env-diff/v1",
        ok: missing.length === 0,
        missing,
        totals: { declared: declared.length, missing: missing.length },
      },
    };
  } catch (err) {
    const { explainUnexpected } = await import("./errors.ts");
    return fail(explainUnexpected(err));
  }
}
