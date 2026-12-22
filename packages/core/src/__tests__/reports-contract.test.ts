/**
 * Public contract of the `--json` report builders behind `stack providers`,
 * `stack templates list` and `stack recommend` (and the MCP catalog tools,
 * which call the same builders). Agents parse these payloads, so the tests
 * pin shapes, invariants and the user-facing error text rather than internals.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDERS_REF, PROVIDER_CATEGORIES } from "../catalog.ts";
import type { StackConfig } from "../config.ts";
import { getProvider, listProviderNames } from "../providers/index.ts";
import {
  PROVIDER_CATEGORY_NAMES,
  buildDepsReport,
  buildProvidersReport,
  buildRecommendReport,
  buildTemplatesReport,
  depsHuman,
  projectsHuman,
  providersLines,
  recommendGuidance,
  resolveProviderCategory,
  templatesLines,
  unknownCategoryMessage,
} from "../reports.ts";
import { listTemplates } from "../templates.ts";

describe("stack providers --json report", () => {
  test("lists every registry provider once, in registry order, with the v1 row shape", async () => {
    const report = await buildProvidersReport();
    const names = listProviderNames();
    expect(report.schema).toBe("ashlr.stack.providers/v1");
    expect(report.category).toBeNull();
    expect(report.total).toBe(names.length);
    expect(report.unavailable).toEqual([]);
    expect(report.providers.map((p) => p.name)).toEqual(names);
    for (const row of report.providers) {
      expect(Object.keys(row).sort()).toEqual(
        ["authKind", "category", "displayName", "docs", "name"].sort(),
      );
      expect(row.displayName.length).toBeGreaterThan(0);
      expect(PROVIDER_CATEGORY_NAMES).toContain(row.category);
      expect(row.docs === null || /^https:\/\//.test(row.docs)).toBe(true);
    }
  });

  test("a category filter keeps only that category and counts only those rows", async () => {
    const all = await buildProvidersReport();
    const report = await buildProvidersReport("database");
    expect(report.category).toBe("database");
    expect(report.providers.length).toBeGreaterThan(0);
    expect(report.providers.every((p) => p.category === "database")).toBe(true);
    expect(report.total).toBe(report.providers.length);
    expect(report.providers).toEqual(all.providers.filter((p) => p.category === "database"));
  });

  test("catalog rows stay in parity with every provider adapter", async () => {
    // buildProvidersReport serves PROVIDERS_REF without loading adapter
    // modules — this is the drift alarm for that fast path. An adapter that
    // diverges from its catalog row must be fixed in one place or the other.
    const catalog = new Map(PROVIDERS_REF.map((p) => [p.name, p]));
    for (const name of listProviderNames()) {
      const ref = catalog.get(name);
      if (!ref) throw new Error(`${name} is in the registry but not PROVIDERS_REF`);
      const adapter = await getProvider(name);
      expect({
        name: adapter.name,
        displayName: adapter.displayName,
        category: adapter.category,
        authKind: adapter.authKind,
        docs: adapter.docs ?? null,
      }).toEqual({
        name: ref.name,
        displayName: ref.displayName,
        category: ref.category.toLowerCase() as typeof adapter.category,
        authKind: ref.authKind,
        docs: ref.docs,
      });
    }
  });

  test("category names resolve in any case and unknown ones get a message naming every choice", () => {
    expect(PROVIDER_CATEGORY_NAMES).toEqual(PROVIDER_CATEGORIES.map((c) => c.toLowerCase()));
    expect(resolveProviderCategory("  DataBase ")).toBe("database");
    expect(resolveProviderCategory("databases")).toBeNull();
    expect(resolveProviderCategory("")).toBeNull();
    const message = unknownCategoryMessage("nope");
    expect(message).toStartWith('Unknown category "nope".');
    for (const name of PROVIDER_CATEGORY_NAMES) expect(message).toContain(name);
  });
});

describe("human providers and templates text", () => {
  const report = {
    schema: "ashlr.stack.providers/v1" as const,
    category: null,
    total: 3,
    providers: [
      { name: "neon", displayName: "Neon", category: "database", authKind: "pat", docs: null },
      { name: "openai", displayName: "OpenAI", category: "ai", authKind: "api_key", docs: null },
      {
        name: "launchdarkly",
        displayName: "LaunchDarkly",
        category: "ai",
        authKind: "api_key",
        docs: null,
      },
    ],
    unavailable: [],
  };

  test("groups providers under sorted categories and closes with the count", () => {
    expect(providersLines(report)).toEqual([
      "",
      "  ai",
      "    · openai       (api_key)  OpenAI",
      "    · launchdarkly (api_key)  LaunchDarkly",
      "",
      "  database",
      "    · neon         (pat)  Neon",
      "",
      "  3 providers total. Add one with: stack add <name>",
      "",
    ]);
  });

  test("a category report says which category the count is for", () => {
    const lines = providersLines({ ...report, category: "ai", total: 2 });
    expect(lines.at(-2)).toBe("  2 providers in ai. Add one with: stack add <name>");
  });

  test("the paint wraps headings, bullets and the closing line only", () => {
    const tag = (t: string) => (s: string) => `<${t}>${s}</${t}>`;
    const paint = {
      bold: tag("b"),
      dim: tag("d"),
      cyan: tag("c"),
      green: tag("g"),
      red: tag("r"),
      yellow: tag("y"),
    };
    const lines = providersLines({ ...report, providers: [report.providers[0]], total: 1 }, paint);
    expect(lines).toEqual([
      "",
      "  <b>database</b>",
      "    <c>·</c> neon         <d>(pat)</d>  Neon",
      "",
      "<d>  1 providers total. Add one with: stack add <name></d>",
      "",
    ]);
    expect(templatesLines(["a"], paint)).toEqual(["", "  <c>·</c> <b>a</b>", ""]);
  });

  test("templates are one bullet each between blank lines", () => {
    expect(templatesLines(["a", "b"])).toEqual(["", "  · a", "  · b", ""]);
  });
});

describe("stack templates list --json report", () => {
  test("lists every bundled template with services that name secrets, never values", async () => {
    const report = await buildTemplatesReport();
    expect(report.schema).toBe("ashlr.stack.templates/v1");
    expect(report.templates.map((t) => t.name)).toEqual(listTemplates());
    expect(report.total).toBe(report.templates.length);
    expect(report.total).toBeGreaterThan(0);
    // temporal-worker-phantom declares no services on purpose (no Temporal provider).
    expect(report.templates.some((t) => t.services.length > 0)).toBe(true);
    for (const template of report.templates) {
      for (const service of template.services) {
        expect(service.name.length).toBeGreaterThan(0);
        expect(service.provider.length).toBeGreaterThan(0);
        expect(service.mcp === null || typeof service.mcp === "string").toBe(true);
        // Secret names are env-var identifiers; a value would not match.
        for (const secret of service.secrets) expect(secret).toMatch(/^[A-Z][A-Z0-9_]*$/);
      }
    }
  });
});

describe("stack recommend --json report", () => {
  test("a blank query is rejected with guidance and an empty, well-formed payload", () => {
    const report = buildRecommendReport({ query: "   " });
    expect(report.ok).toBe(false);
    if (report.ok || report.reason !== "query") throw new Error("expected a query rejection");
    expect(report.output).toEqual({
      query: "",
      hits: [],
      byCategory: {},
      guidance: 'Provide a query: stack recommend "what you\'re building".',
    });
  });

  test("defaults to 6 hits, trims the query, and rounds scores to 3 decimals", () => {
    const report = buildRecommendReport({ query: "  postgres database and stripe payments  " });
    if (!report.ok) throw new Error(`unexpected rejection: ${JSON.stringify(report)}`);
    expect(report.k).toBe(6);
    expect(report.query).toBe("postgres database and stripe payments");
    expect(report.output.query).toBe(report.query);
    expect(report.output.hits.length).toBeGreaterThan(0);
    expect(report.output.hits.length).toBeLessThanOrEqual(6);
    expect(report.output.hits.map((h) => h.name)).toContain("stripe");
    for (const hit of [...report.output.hits, ...Object.values(report.output.byCategory).flat()]) {
      expect(Number(hit.score.toFixed(3))).toBe(hit.score);
    }
    // Guidance tells the agent how to apply the top picks.
    expect(report.output.guidance).toContain(`stack add ${report.output.hits[0]?.name}`);
  });

  test("--k bounds the hit count", () => {
    const report = buildRecommendReport({ query: "database", k: " 2 " });
    if (!report.ok) throw new Error("unexpected rejection");
    expect(report.k).toBe(2);
    expect(report.output.hits.length).toBeLessThanOrEqual(2);
  });

  test.each(["0", "-3", "1.5", "abc"])("--k %p is rejected naming the typed value", (k) => {
    const report = buildRecommendReport({ query: "database", k });
    expect(report).toEqual({
      ok: false,
      reason: "k",
      message: `Invalid --k "${k}". Use a whole number of results, 1 or more (default 6).`,
    });
  });

  test("--k with no value, and `--k -1` that citty swallows, name what the user typed", () => {
    const bare = buildRecommendReport({ query: "database", k: "" });
    expect(bare.ok).toBe(false);
    if (bare.ok || bare.reason !== "k") throw new Error("expected k rejection");
    expect(bare.message).toStartWith("Invalid --k with no value.");

    const negative = buildRecommendReport({
      query: "database",
      k: "",
      rawArgs: ["database", "--k", "-1"],
    });
    if (negative.ok || negative.reason !== "k") throw new Error("expected k rejection");
    expect(negative.message).toStartWith('Invalid --k "-1".');
  });

  test("--category matches any case and only returns that category", () => {
    const report = buildRecommendReport({ query: "postgres with auth", category: "DATABASE" });
    if (!report.ok) throw new Error("unexpected rejection");
    expect(report.categories).toEqual(["Database"]);
    expect(report.output.hits.length).toBeGreaterThan(0);
    expect(report.output.hits.every((h) => h.category === "Database")).toBe(true);
  });

  test("an unknown --category is rejected naming every category", () => {
    const report = buildRecommendReport({ query: "database", category: "Nope" });
    if (report.ok || report.reason !== "category") throw new Error("expected category rejection");
    expect(report.message).toStartWith('Unknown category "Nope".');
    for (const c of PROVIDER_CATEGORIES) expect(report.message).toContain(c);
  });

  test("guidance with no hits suggests describing a concrete capability", () => {
    expect(recommendGuidance([], [...PROVIDER_CATEGORIES])).toStartWith("No strong matches.");
  });
});

describe("deps and projects human bodies", () => {
  const config = {
    stack: { version: "1", project_id: "stk_x" },
    services: {
      openai: { provider: "openai", secrets: ["OPENAI_API_KEY"], mcp: "openai" },
      ghost: { provider: "nope", secrets: [] },
    },
  } as unknown as StackConfig;

  test("deps draws the graph, names unresolved services and closes with the totals", async () => {
    const body = depsHuman(await buildDepsReport(config), config);
    expect(body).toEqual({
      lines: [
        "",
        "  stk_x",
        "",
        "  └── ai",
        "      └── ● OpenAI mcp:openai",
        "          · OPENAI_API_KEY",
        "",
        '  ! ghost: unknown provider "nope", not in the graph. Run `stack providers` for the supported names.',
        "",
      ],
      outro: "2 services · 1 secrets · 1 MCP server(s)",
    });
  });

  test("deps with no services is only the closing hint", async () => {
    const empty = { ...config, services: {} } as StackConfig;
    const body = depsHuman(await buildDepsReport(empty), empty);
    expect(body.lines).toEqual([]);
    expect(body.outro).toContain("stack add <provider>");
  });

  test("projects are two lines each, or the closing hint when none are registered", () => {
    const row = {
      name: "app",
      path: "/p/app",
      project_id: "stk_a",
      template: "starter",
      services: ["openai"],
      last_seen: "2026-01-01T00:00:00.000Z",
    };
    expect(projectsHuman([row, { ...row, name: "bare", template: null, services: [] }])).toEqual({
      lines: [
        "",
        "  ● app [starter]  stk_a",
        "    /p/app · openai",
        "  ● bare  stk_a",
        "    /p/app · no services",
        "",
      ],
    });
    expect(projectsHuman([])).toEqual({
      lines: [],
      outro: "No projects registered yet. Run `stack init` in one to start.",
    });
  });
});
