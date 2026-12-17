import { PROVIDER_CATEGORIES, type ProviderRef } from "../catalog.ts";
import { type RetrievalHit, retrieveByCategory, topHitsByCategory } from "./catalog-index.ts";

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

type FormatApplyExample = (names: string[]) => string;

const cliApplyExample: FormatApplyExample = (names) =>
  `${names.map((name) => `stack add ${name}`).join(" && ")} (one command per service; choose other providers as needed).`;

export function recommendGuidance(
  hits: RetrievalHit[],
  categories: string[],
  formatApplyExample: FormatApplyExample = cliApplyExample,
): string {
  if (hits.length === 0) {
    return "No strong matches. Try describing the concrete capability you need (e.g. 'postgres database', 'stripe subscriptions', 'deploy frontend').";
  }
  const covered = new Set(hits.map((h) => h.provider.category));
  const missing = categories.filter((c) => !covered.has(c as ProviderRef["category"]));
  const topByCat = topHitsByCategory(hits).map(([cat, h]) => `${cat}→${h.provider.name}`);
  const parts = [`Top pick per category: ${topByCat.join(", ")}.`];
  if (missing.length > 0) {
    parts.push(
      `No matches surfaced for: ${missing.join(", ")}. Add terms for those categories if the user needs them.`,
    );
  }
  const names = hits.slice(0, 3).map((hit) => hit.provider.name);
  parts.push(`Apply a chosen set with: ${formatApplyExample(names)}`);
  return parts.join(" ");
}

/**
 * `{ category → [{ name, score }] }` digest of a grouped retrieval. Shared by
 * the JSON report and the site's client-side fallback, which must emit the
 * same shape.
 */
export function summarizeByCategory(
  grouped: Record<string, RetrievalHit[]>,
): Record<string, Array<{ name: string; score: number }>> {
  return Object.fromEntries(
    Object.entries(grouped).map(([cat, catHits]) => [
      cat,
      catHits.map((h) => ({
        name: h.provider.name,
        score: Number(h.score.toFixed(3)),
      })),
    ]),
  );
}

export function formatRecommendOutput(
  query: string,
  hits: RetrievalHit[],
  formatApplyExample?: FormatApplyExample,
): RecommendOutput {
  return {
    query,
    hits: hits.map((h) => toRecommendOutputHit(h)),
    byCategory: summarizeByCategory(retrieveByCategory(query, { k: 20 })),
    guidance: recommendGuidance(hits, [...PROVIDER_CATEGORIES], formatApplyExample),
  };
}
