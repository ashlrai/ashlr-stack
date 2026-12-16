/**
 * Shared machine-readable report builders.
 *
 * The `stack providers --json`, `stack templates list --json` and
 * `stack recommend --json` payloads are built here so the CLI commands and
 * the MCP server's in-process catalog path emit the exact same shapes.
 * Fields may be added but existing ones must not change meaning.
 */
import { type RetrievalHit, retrieve, retrieveByCategory } from "./ai/catalog-index.ts";
import { PROVIDER_CATEGORIES, type ProviderRef } from "./catalog.ts";
import { getProvider, listProviderNames } from "./providers/index.ts";
import { listTemplates, loadTemplate } from "./templates.ts";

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
 * provider that failed to load is listed in `unavailable` instead of `providers`.
 * With `--category`, `category` names it and `total` counts the providers in
 * that category; `unavailable` still lists every load failure, since a
 * provider that failed to load has no known category.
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
  return `Unknown category "${input}". Use one of: ${PROVIDER_CATEGORY_NAMES.join(", ")}`;
}

export async function buildProvidersReport(category?: string): Promise<ProvidersReport> {
  const names = listProviderNames();
  const providers: ProviderRow[] = [];
  const unavailable: string[] = [];
  // Load every provider module concurrently; results keep registry order.
  const loaded = await Promise.allSettled(names.map((name) => getProvider(name)));
  loaded.forEach((result, i) => {
    if (result.status === "rejected") {
      unavailable.push(names[i] as string);
      return;
    }
    const p = result.value;
    if (category && p.category !== category) return;
    providers.push({
      name: p.name,
      displayName: p.displayName,
      category: p.category,
      authKind: p.authKind,
      docs: p.docs ?? null,
    });
  });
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

export interface RecommendOutputHit {
  name: string;
  displayName: string;
  category: string;
  authKind: string;
  secrets: string[];
  blurb: string;
  score: number;
  matched: string[];
  rationale?: string;
}

export interface RecommendOutput {
  query: string;
  hits: RecommendOutputHit[];
  byCategory: Record<string, Array<{ name: string; score: number }>>;
  guidance: string;
  recipe?: { id: string; path: string };
  inference?: { mode: "synth" | "mcp-delegated"; backend: string; note?: string };
}

export function toRecommendOutputHit(hit: RetrievalHit, rationale?: string): RecommendOutputHit {
  return {
    name: hit.provider.name,
    displayName: hit.provider.displayName,
    category: hit.provider.category,
    authKind: hit.provider.authKind,
    secrets: hit.provider.secrets,
    blurb: hit.provider.blurb,
    score: Number(hit.score.toFixed(3)),
    matched: hit.matched,
    rationale,
  };
}

export function recommendGuidance(hits: RetrievalHit[], categories: string[]): string {
  if (hits.length === 0) {
    return "No strong matches. Try describing the concrete capability you need (e.g. 'postgres database', 'stripe subscriptions', 'deploy frontend').";
  }
  const covered = new Set(hits.map((h) => h.provider.category));
  const missing = categories.filter((c) => !covered.has(c as ProviderRef["category"]));
  const topByCat = Object.entries(
    hits.reduce<Record<string, RetrievalHit>>((acc, h) => {
      if (!acc[h.provider.category] || acc[h.provider.category].score < h.score) {
        acc[h.provider.category] = h;
      }
      return acc;
    }, {}),
  )
    .sort((a, b) => b[1].score - a[1].score)
    .map(([cat, h]) => `${cat}→${h.provider.name}`);
  const parts = [`Top pick per category: ${topByCat.join(", ")}.`];
  if (missing.length > 0) {
    parts.push(
      `No matches surfaced for: ${missing.join(", ")}. Add terms for those categories if the user needs them.`,
    );
  }
  parts.push(
    `Apply a chosen set with: ${hits
      .slice(0, 3)
      .map((h) => `stack add ${h.provider.name}`)
      .join(" && ")} (one command per service; choose other providers as needed).`,
  );
  return parts.join(" ");
}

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
  const output: RecommendOutput = {
    query,
    hits: hits.map((h) => toRecommendOutputHit(h)),
    byCategory: Object.fromEntries(
      Object.entries(retrieveByCategory(query, { k: 20 })).map(([cat, catHits]) => [
        cat,
        catHits.map((h) => ({
          name: h.provider.name,
          score: Number(h.score.toFixed(3)),
        })),
      ]),
    ),
    guidance: recommendGuidance(hits, [...PROVIDER_CATEGORIES]),
  };
  return { ok: true, query, k, categories, hits, output };
}
