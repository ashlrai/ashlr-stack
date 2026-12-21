import { afterEach, describe, expect, test } from "bun:test";
import { DOCS_NAV, neighboursOf } from "../src/lib/docs-nav";
import { ensureHeadingId } from "../src/lib/heading-ids";
import {
  breadcrumbSchema,
  homepageSchemas,
  itemListSchema,
  techArticleSchema,
} from "../src/lib/structured-data";

const pages = DOCS_NAV.flatMap((g) => g.items);

describe("neighboursOf (docs prev/next)", () => {
  test("returns the adjacent pages in sidebar order", () => {
    const mid = Math.floor(pages.length / 2);
    const r = neighboursOf(pages[mid].href);
    expect(r.prev).toBe(pages[mid - 1]);
    expect(r.next).toBe(pages[mid + 1]);
  });

  test("the first page has no prev and the last has no next", () => {
    expect(neighboursOf(pages[0].href).prev).toBeUndefined();
    expect(neighboursOf(pages[pages.length - 1].href).next).toBeUndefined();
  });

  test("a missing trailing slash resolves to the same page", () => {
    const mid = pages[1];
    expect(neighboursOf(mid.href.replace(/\/$/, ""))).toEqual(neighboursOf(mid.href));
  });

  test("an unknown path has no neighbours", () => {
    expect(neighboursOf("/docs/does-not-exist/")).toEqual({});
  });
});

/** Minimal heading + document stand-in; ensureHeadingId only touches id/textContent/getElementById. */
function heading(text: string, id = ""): HTMLHeadingElement {
  return { id, textContent: text } as unknown as HTMLHeadingElement;
}

describe("ensureHeadingId", () => {
  const g = globalThis as { document?: unknown };
  const original = g.document;
  afterEach(() => {
    g.document = original;
  });
  function withDocument(existing: string[] = []) {
    g.document = { getElementById: (id: string) => (existing.includes(id) ? {} : null) };
  }

  test("derives a lowercase hyphenated slug from the heading text", () => {
    withDocument();
    const h = heading("  Getting Started: the `stack init` flow!  ");
    expect(ensureHeadingId(h, new Set())).toBe(true);
    expect(h.id).toBe("getting-started-the-stack-init-flow");
  });

  test("de-dupes repeated headings and ids already in the document", () => {
    withDocument(["faq"]);
    const seen = new Set<string>();
    const a = heading("Setup");
    const b = heading("Setup");
    const c = heading("FAQ");
    ensureHeadingId(a, seen);
    ensureHeadingId(b, seen);
    ensureHeadingId(c, seen);
    expect([a.id, b.id, c.id]).toEqual(["setup", "setup-2", "faq-2"]);
  });

  test("keeps an author-set id and records it as seen", () => {
    withDocument();
    const seen = new Set<string>();
    const h = heading("Anything", "custom");
    expect(ensureHeadingId(h, seen)).toBe(true);
    expect(h.id).toBe("custom");
    expect(seen.has("custom")).toBe(true);
  });

  test("skips headings with no usable slug", () => {
    withDocument();
    const h = heading("🚀 !!!");
    expect(ensureHeadingId(h, new Set())).toBe(false);
    expect(h.id).toBe("");
  });

  test("caps slugs at 80 characters", () => {
    withDocument();
    const h = heading("word ".repeat(40));
    ensureHeadingId(h, new Set());
    expect(h.id.length).toBeLessThanOrEqual(80);
  });
});

describe("structured-data contracts", () => {
  const base = { headline: "H", description: "D", url: "https://stack.ashlr.ai/docs/x" };

  test("techArticle: dateModified defaults to datePublished; explicit null omits both", () => {
    const dated = techArticleSchema({ ...base, datePublished: "2026-01-02" });
    expect(dated.datePublished).toBe("2026-01-02");
    expect(dated.dateModified).toBe("2026-01-02");

    const undated = techArticleSchema({ ...base, datePublished: null });
    expect("datePublished" in undated).toBe(false);
    expect("dateModified" in undated).toBe(false);
    expect("articleSection" in undated).toBe(false);
  });

  test("breadcrumb: positions are 1-based and relative urls become absolute", () => {
    const s = breadcrumbSchema([
      { name: "Home", url: "/" },
      { name: "Docs", url: "/docs/" },
      { name: "Ext", url: "https://example.com/a" },
    ]) as { itemListElement: { position: number; item: string }[] };
    expect(s.itemListElement.map((e) => e.position)).toEqual([1, 2, 3]);
    expect(s.itemListElement.map((e) => e.item)).toEqual([
      "https://stack.ashlr.ai/",
      "https://stack.ashlr.ai/docs/",
      "https://example.com/a",
    ]);
  });

  test("itemList: counts entries, omits unset fields, merges extra", () => {
    const s = itemListSchema({
      name: "L",
      items: [{ name: "a", url: "/docs/a", extra: { x: 1 } }, { name: "b", type: "SoftwareSourceCode" }],
    }) as {
      numberOfItems: number;
      itemListOrder: string;
      itemListElement: { position: number; item: Record<string, unknown> }[];
    } & Record<string, unknown>;
    expect(s.numberOfItems).toBe(2);
    expect(s.itemListOrder).toBe("https://schema.org/ItemListOrderAscending");
    expect("description" in s).toBe(false);
    expect("url" in s).toBe(false);
    expect(s.itemListElement[0].item).toEqual({
      "@type": "Thing",
      name: "a",
      url: "https://stack.ashlr.ai/docs/a",
      x: 1,
    });
    expect(s.itemListElement[1].item).toEqual({ "@type": "SoftwareSourceCode", name: "b" });
  });

  test("homepage set is JSON-serializable and has no invented ratings", () => {
    const schemas = homepageSchemas();
    expect(schemas.map((s) => s["@type"])).toEqual([
      "Organization",
      "WebSite",
      "SoftwareApplication",
      "FAQPage",
      "BreadcrumbList",
    ]);
    const json = JSON.stringify(schemas);
    expect(json).not.toContain("aggregateRating");
    expect(json).not.toContain("reviewCount");
  });
});
