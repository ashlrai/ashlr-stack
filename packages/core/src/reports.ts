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
import { type StackConfig, UNPROVISIONED_CREATED_AT } from "./config.ts";
import {
  PhantomNotInstalledError,
  closestName,
  explainUnexpected,
  jsonError,
  notInStackMessage,
} from "./errors.ts";
import { type Paint, plain } from "./list.ts";
import type { HealthStatus } from "./providers/_base.ts";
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
  const { listTemplates, loadTemplate } = await import("./entry-templates.ts");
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

/**
 * Human lines for `stack providers`, one `console.log` each, after the
 * command's intro banner. Shared with the MCP server, which serves the
 * default (non-JSON) `stack_providers` call in-process with `plain`.
 */
export function providersLines(report: ProvidersReport, c: Paint = plain): string[] {
  const byCategory = new Map<string, ProviderRow[]>();
  for (const p of report.providers) {
    const rows = byCategory.get(p.category);
    if (rows) rows.push(p);
    else byCategory.set(p.category, [p]);
  }
  const lines = [""];
  for (const category of [...byCategory.keys()].sort()) {
    lines.push(`  ${c.bold(category)}`);
    for (const p of byCategory.get(category) ?? []) {
      lines.push(
        `    ${c.cyan("·")} ${p.name.padEnd(12)} ${c.dim(`(${p.authKind})`)}  ${p.displayName}`,
      );
    }
    lines.push("");
  }
  const scope = report.category ? `in ${report.category}` : "total";
  lines.push(c.dim(`  ${report.total} providers ${scope}. Add one with: stack add <name>`), "");
  return lines;
}

/** Human lines for `stack templates list`, after the intro banner. */
export function templatesLines(names: string[], c: Paint = plain): string[] {
  return ["", ...names.map((name) => `  ${c.cyan("·")} ${c.bold(name)}`), ""];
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

/** A command's human body: one `console.log` per line, then the closing line (clack `outro`, dim). */
export interface HumanBody {
  lines: string[];
  outro?: string;
}

/**
 * `stack deps` after the intro banner. `config` supplies the provider name of
 * each unresolved service. Shared with the MCP server, which serves the
 * default (non-JSON) `stack_deps` call in-process with `plain`.
 */
export function depsHuman(report: DepsReport, config: StackConfig, c: Paint = plain): HumanBody {
  if (report.totals.services === 0) {
    return {
      lines: [],
      outro: "No services yet. Add one with `stack add <provider>` (see `stack providers`).",
    };
  }
  const lines = ["", `  ${c.bold(config.stack.project_id)}`];
  if (report.template) lines.push(`  ${c.dim("template:")} ${report.template}`);
  lines.push("");

  const { categories } = report;
  categories.forEach(({ category, services }, i) => {
    const isLast = i === categories.length - 1;
    const cont = isLast ? "   " : "│  ";
    lines.push(`  ${isLast ? "└──" : "├──"} ${c.bold(category)}`);
    services.forEach((item, j) => {
      const subLast = j === services.length - 1;
      const subCont = subLast ? "   " : "│  ";
      const mcpTag = item.mcp ? c.cyan(` mcp:${item.mcp}`) : "";
      lines.push(
        `  ${cont} ${subLast ? "└──" : "├──"} ${c.green("●")} ${item.displayName}${mcpTag}`,
      );
      for (const secret of item.secrets) {
        lines.push(`  ${cont} ${subCont} ${c.dim("·")} ${c.dim(secret)}`);
      }
    });
    if (!isLast) lines.push("  │");
  });
  if (categories.length > 0) lines.push("");

  // The footer counts every service, so say which ones the graph leaves out.
  for (const name of report.unresolved) {
    lines.push(
      `  ${c.yellow("!")} ${name}: unknown provider "${config.services[name].provider}", not in the graph. Run \`stack providers\` for the supported names.`,
    );
  }
  if (report.unresolved.length > 0) lines.push("");

  const { totals } = report;
  return {
    lines,
    outro: `${totals.services} services · ${totals.secrets} secrets · ${totals.mcp} MCP server(s)`,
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
  const { listProjects } = await import("./entry-registry.ts");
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

/** `stack projects list` after the intro banner; the MCP server renders it with `plain`. */
export function projectsHuman(projects: ProjectsReport["projects"], c: Paint = plain): HumanBody {
  if (projects.length === 0) {
    return { lines: [], outro: "No projects registered yet. Run `stack init` in one to start." };
  }
  const lines = [""];
  for (const p of projects) {
    const template = p.template ? c.dim(` [${p.template}]`) : "";
    const services = c.dim(p.services.length ? ` · ${p.services.join(", ")}` : " · no services");
    lines.push(
      `  ${c.green("●")} ${c.bold(p.name)}${template}  ${c.dim(p.project_id)}`,
      `    ${c.dim(p.path)}${services}`,
    );
  }
  lines.push("");
  return { lines };
}

// ── env (vault inventory) ───────────────────────────────────────────────────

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

/**
 * `--env <name>` only labels the report (the vault is not per-environment), so
 * a typo would silently print a report for an environment that does not
 * exist. Returns the error for a name `.stack.toml` does not declare.
 */
export function unknownEnvError(
  env: string | undefined,
  environments: ReadonlyArray<{ name: string }>,
): string | undefined {
  // "dev" is the implicit default of `--env`, so it is always accepted.
  if (env === undefined || env === "dev") return undefined;
  const names = environments.map((e) => e.name);
  if (names.includes(env)) return undefined;
  return `Unknown environment "${env}". This project declares: ${names.join(", ") || "(none)"}. Pass one of those with --env, or add [[environments]] name = "${env}" to .stack.toml.`;
}

export async function buildEnvJson(opts: {
  kind: "show" | "diff";
  env?: string;
  cwd?: string;
}): Promise<EnvJsonResult> {
  const fail = (error: string): EnvJsonResult => ({ payload: { error }, exitCode: 1 });
  try {
    const { __resetPhantomCache, readConfig, readVault } = await import("./entry-env-report.ts");
    const vault = readVault(opts.cwd);
    if (!(await vault.installed)) {
      // The MCP server is long-lived: forget the negative answer so a Phantom
      // installed after this call is found by the retry (a CLI run exits anyway).
      __resetPhantomCache();
      return fail(new PhantomNotInstalledError().message);
    }
    const config = await readConfig(opts.cwd);
    const badEnv =
      opts.kind === "show" ? unknownEnvError(opts.env, config.environments) : undefined;
    if (badEnv) return fail(badEnv);
    const vaultKeys = new Set(await vault.names);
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
    return fail(explainUnexpected(err));
  }
}

/**
 * `stack env show` after the intro banner: each declared secret's vault
 * presence, then vault orphans. Shared with the MCP server, which serves the
 * default (non-JSON) `stack_env_show` call in-process with `plain`.
 */
export function envShowHuman(
  config: StackConfig,
  vaultKeys: ReadonlySet<string>,
  c: Paint = plain,
): HumanBody {
  const lines = [""];
  for (const [name, entry] of Object.entries(config.services)) {
    lines.push(`  ${c.bold(name)}`);
    for (const slot of entry.secrets) {
      const present = vaultKeys.has(slot);
      const dot = present ? c.green("●") : c.red("○");
      const value = present ? c.dim("(phm_…)") : c.red("missing");
      lines.push(`    ${dot} ${slot.padEnd(30)} ${value}`);
    }
  }
  const declared = new Set(Object.values(config.services).flatMap((e) => e.secrets));
  const orphans = [...vaultKeys].filter((k) => !declared.has(k)).sort();
  if (orphans.length > 0) {
    lines.push("", c.dim("  orphans in vault (not referenced by any service):"));
    for (const k of orphans) lines.push(`    ${c.yellow("●")} ${k}`);
  }
  lines.push("");
  return {
    lines,
    outro: `${declared.size} declared · ${vaultKeys.size} in vault · ${orphans.length} orphan(s)`,
  };
}

/**
 * `stack env diff` after the intro banner. `ok` is false when a declared
 * secret is missing: `outro` is then the error line and the command exits 1.
 */
export function envDiffHuman(
  config: StackConfig,
  vaultKeys: ReadonlySet<string>,
  c: Paint = plain,
): HumanBody & { ok: boolean } {
  const missing = Object.values(config.services).flatMap((e) =>
    e.secrets.filter((slot) => !vaultKeys.has(slot)),
  );
  if (missing.length === 0) return { lines: [], outro: "All declared secrets present.", ok: true };
  return {
    lines: missing.map((s) => `  ${c.red("○")} ${s}`),
    outro: `${missing.length} declared secret(s) are not in the Phantom vault, so \`stack exec\` cannot inject them. Load them from a file with \`stack import --from .env\`, or run \`stack doctor --fix\` to re-provision the services.`,
    ok: false,
  };
}

/**
 * The default (non-JSON) `stack env show|diff` output for the MCP server:
 * the CLI's text for a readable project and an installed Phantom, else
 * `undefined` so the caller runs the CLI for its own error output.
 */
export async function buildEnvHuman(opts: {
  kind: "show" | "diff";
  cwd?: string;
}): Promise<(HumanBody & { ok: boolean; title: string }) | undefined> {
  const { __resetPhantomCache, readConfig, readVault } = await import("./entry-env-report.ts");
  const vault = readVault(opts.cwd);
  if (!(await vault.installed)) {
    __resetPhantomCache(); // the MCP server is long-lived: a later install must be found
    return undefined;
  }
  const config = await readConfig(opts.cwd);
  const vaultKeys = new Set(await vault.names);
  // `--env` defaults to dev, which is always valid.
  return opts.kind === "show"
    ? { ...envShowHuman(config, vaultKeys), ok: true, title: "stack env show (dev)" }
    : { ...envDiffHuman(config, vaultKeys), title: "stack env diff" };
}

export interface InfoJsonResult {
  payload: Record<string, unknown>;
  exitCode: 0 | 1;
}

/**
 * The `stack info <service> --json` report, shared by the CLI command and the
 * MCP server's in-process path. A missing project, service or provider is an
 * `ashlr.stack.error/v1` payload with exit 1; `in_vault` is null when the
 * vault is unreadable.
 */
export async function buildInfoJson(service: string, cwd?: string): Promise<InfoJsonResult> {
  const fail = (error: string): InfoJsonResult => ({
    payload: jsonError(error) as unknown as Record<string, unknown>,
    exitCode: 1,
  });
  const { __resetPhantomCache, getService, listSecrets, readConfig } = await import(
    "./entry-env-report.ts"
  );
  let entry: ReturnType<typeof getService>;
  let configured: string[] = [];
  try {
    const config = await readConfig(cwd);
    configured = Object.keys(config.services);
    entry = getService(config, service);
  } catch (err) {
    return fail(explainUnexpected(err));
  }
  if (!entry) return fail(notInStackMessage(service, configured));
  let provider: Awaited<ReturnType<typeof getProvider>>;
  try {
    provider = await getProvider(entry.provider, service);
  } catch (err) {
    // A hand-edited or newer .stack.toml can name a provider this CLI lacks.
    return fail(explainUnexpected(err));
  }
  let vaultKeys: Set<string> | null = null;
  try {
    vaultKeys = new Set(await listSecrets(cwd));
  } catch (err) {
    // The MCP server is long-lived: forget a missing Phantom so one installed
    // after this call is found by the next one.
    if (err instanceof PhantomNotInstalledError) __resetPhantomCache();
  }
  let health: HealthStatus | null = null;
  if (provider.healthcheck) {
    try {
      health = await provider.healthcheck(
        { cwd: cwd ?? process.cwd(), interactive: false, log: () => {} },
        entry,
      );
    } catch (err) {
      health = { kind: "error", detail: `healthcheck threw: ${explainUnexpected(err)}` };
    }
  }
  return {
    exitCode: 0,
    payload: {
      schema: "ashlr.stack.info/v1",
      service,
      provider: entry.provider,
      display_name: provider.displayName,
      category: provider.category,
      auth_kind: provider.authKind,
      resource_id: entry.resource_id ?? null,
      region: entry.region ?? null,
      created_at: entry.created_at === UNPROVISIONED_CREATED_AT ? null : (entry.created_at ?? null),
      created_by: entry.created_by ?? null,
      docs: provider.docs || null,
      dashboard: provider.dashboardUrl?.(entry) || null,
      mcp: entry.mcp ?? null,
      meta: entry.meta ?? {},
      secrets: entry.secrets.map((name) => ({
        name,
        in_vault: vaultKeys ? vaultKeys.has(name) : null,
      })),
      health,
    },
  };
}
