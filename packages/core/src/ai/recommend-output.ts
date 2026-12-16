import { PROVIDER_CATEGORIES, type ProviderRef } from "../catalog.ts";
import { type RetrievalHit, retrieveByCategory } from "./catalog-index.ts";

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
  const names = hits.slice(0, 3).map((hit) => hit.provider.name);
  parts.push(`Apply a chosen set with: ${formatApplyExample(names)}`);
  return parts.join(" ");
}

export function formatRecommendOutput(
  query: string,
  hits: RetrievalHit[],
  formatApplyExample?: FormatApplyExample,
): RecommendOutput {
  return {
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
    guidance: recommendGuidance(hits, [...PROVIDER_CATEGORIES], formatApplyExample),
  };
}
