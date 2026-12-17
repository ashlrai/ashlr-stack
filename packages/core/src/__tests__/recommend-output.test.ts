import { describe, expect, test } from "bun:test";
import { retrieve } from "../ai/catalog-index.ts";
import {
  formatRecommendOutput,
  recommendGuidance,
  toRecommendOutputHit,
} from "../ai/recommend-output.ts";
import type { ProviderRef } from "../catalog.ts";

/**
 * Behavior contract of the recommend output builders behind
 * `stack recommend --json`, the MCP `stack_recommend` tool and the site's
 * /api/recommend route. Agents parse these payloads, so the tests pin the
 * emitted shapes and guidance text rather than scorer internals (the scorer
 * itself is pinned in catalog-index.test.ts).
 */

function fakeProvider(overrides: Partial<ProviderRef> = {}): ProviderRef {
  return {
    name: "acme-db",
    displayName: "Acme DB",
    category: "Database",
    authKind: "api_key",
    secrets: ["ACME_API_KEY"],
    blurb: "A test database.",
    dashboard: "https://acme.test/dash",
    docs: "https://acme.test/docs",
    howTo: "Get a key from the dashboard.",
    ...overrides,
  };
}

describe("toRecommendOutputHit", () => {
  test("maps provider fields verbatim and rounds the score to 3 decimals", () => {
    const hit = toRecommendOutputHit(
      { provider: fakeProvider(), score: 1.23456789, matched: ["postgres", "db"] },
      "because reasons",
    );
    expect(hit).toEqual({
      name: "acme-db",
      displayName: "Acme DB",
      category: "Database",
      authKind: "api_key",
      secrets: ["ACME_API_KEY"],
      blurb: "A test database.",
      score: 1.235,
      matched: ["postgres", "db"],
      rationale: "because reasons",
    });
  });

  test("a rationale-less hit serializes without the key", () => {
    const hit = toRecommendOutputHit({ provider: fakeProvider(), score: 0.1, matched: [] });
    expect(hit.rationale).toBeUndefined();
    expect(Object.keys(JSON.parse(JSON.stringify(hit)))).not.toContain("rationale");
  });
});

describe("recommendGuidance", () => {
  test("no hits returns the concrete-capability hint", () => {
    expect(recommendGuidance([], ["Database", "AI"])).toBe(
      "No strong matches. Try describing the concrete capability you need (e.g. 'postgres database', 'stripe subscriptions', 'deploy frontend').",
    );
  });

  test("names the top pick per category ordered by score, then the apply line", () => {
    const hits = [
      { provider: fakeProvider({ category: "AI", name: "acme-ai" }), score: 5, matched: [] },
      { provider: fakeProvider(), score: 9, matched: [] },
      { provider: fakeProvider({ name: "acme-db-2" }), score: 4, matched: [] },
    ];
    const guidance = recommendGuidance(hits, ["Database", "AI", "Auth"]);
    expect(guidance).toStartWith("Top pick per category: Database→acme-db, AI→acme-ai.");
    expect(guidance).toContain("No matches surfaced for: Auth.");
    // The apply line names the first three hits in the order given — callers
    // pass retrieve() output, which already arrives score-sorted.
    expect(guidance).toContain(
      "Apply a chosen set with: stack add acme-ai && stack add acme-db && stack add acme-db-2",
    );
  });

  test("the apply example names at most the first three hits", () => {
    const hits = [0, 1, 2, 3].map((i) => ({
      provider: fakeProvider({ name: `p${i}` }),
      score: 10 - i,
      matched: [],
    }));
    const guidance = recommendGuidance(hits, []);
    expect(guidance).toContain("stack add p0 && stack add p1 && stack add p2");
    expect(guidance).not.toContain("p3");
  });

  test("a custom apply formatter is honored — the site route passes its own", () => {
    const hits = [{ provider: fakeProvider(), score: 1, matched: [] }];
    const guidance = recommendGuidance(hits, [], (names) => `apply ${names.join("+")} yourself`);
    expect(guidance).toContain("Apply a chosen set with: apply acme-db yourself");
  });
});

describe("formatRecommendOutput", () => {
  test("echoes the query and emits hits, byCategory and guidance", () => {
    const output = formatRecommendOutput(
      "postgres database",
      retrieve("postgres database", { k: 6 }),
    );
    expect(output.query).toBe("postgres database");
    expect(output.hits.length).toBeGreaterThan(0);
    expect(output.hits[0]?.name).toBeTruthy();
    expect(output.byCategory.Database?.length).toBeGreaterThan(0);
    for (const rows of Object.values(output.byCategory)) {
      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual(["name", "score"]);
        expect(Number(row.score.toFixed(3))).toBe(row.score);
      }
    }
    expect(output.guidance).toContain("Apply a chosen set with: stack add");
  });

  test("forwards a custom apply formatter into the guidance", () => {
    const output = formatRecommendOutput(
      "postgres database",
      retrieve("postgres database", { k: 3 }),
      (names) => `stack add ${names.join(" ")} (or supply your own list).`,
    );
    expect(output.guidance).toContain("(or supply your own list).");
  });

  test("a query that matches nothing emits the full shape with fallback guidance", () => {
    const output = formatRecommendOutput("🎃🎃🎃", retrieve("🎃🎃🎃"));
    expect(output).toEqual({
      query: "🎃🎃🎃",
      hits: [],
      byCategory: {},
      guidance:
        "No strong matches. Try describing the concrete capability you need (e.g. 'postgres database', 'stripe subscriptions', 'deploy frontend').",
    });
  });

  test("byCategory is the unfiltered landscape, even when hits were category-scoped", () => {
    // `stack recommend --category database` narrows `hits`; byCategory is a
    // fresh k=20 retrieval so an agent can still reason over alternatives.
    const hits = retrieve("postgres database and clerk auth", { categories: ["Database"] });
    const output = formatRecommendOutput("postgres database and clerk auth", hits);
    expect(output.hits.length).toBeGreaterThan(0);
    expect(output.hits.every((h) => h.category === "Database")).toBe(true);
    expect(Object.keys(output.byCategory)).toContain("Auth");
  });
});
