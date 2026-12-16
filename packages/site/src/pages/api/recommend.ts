import type { APIRoute } from "astro";
import { type RetrievalHit, retrieve } from "../../../../core/src/ai/catalog-index";
import { formatRecommendOutput } from "../../../../core/src/ai/recommend-output";

/**
 * /api/recommend
 *
 * Mirror of the `stack recommend --json` CLI output. Accepts a natural-language
 * project description and returns the top-k provider hits plus guidance.
 *
 * Pure retrieval: no auth, no secrets, no IO beyond the bundled catalog. The
 * same `retrieve()` is callable client-side too (see StackBuilder / StackREPL),
 * so this route is redundant on a static deploy — but it's defined so a future
 * adapter (or a client that prefers POST) has a server surface to call.
 *
 * NOTE: the current site deploy is static (no Astro adapter configured), so
 * only GET is prerendered. The GET emits the full catalog-retrieval surface
 * for a fixed sample query; POST handlers only fire once a server adapter
 * (e.g. @astrojs/vercel) is added. StackBuilder already catches fetch failure
 * and falls back to an in-process retrieve() call, so the client path works
 * on both static and server deploys.
 */
export const prerender = true;

interface RecommendRequestBody {
  query?: unknown;
  k?: unknown;
  category?: unknown;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export const GET: APIRoute = async () => {
  return json({
    endpoint: "/api/recommend",
    method: "POST",
    body: { query: "string", k: "number (1..20, default 6)", category: "string?" },
    note: "POST this endpoint with a JSON body to get provider recommendations. The shape mirrors `stack recommend --json`. Server-side execution requires an Astro server adapter; the client-side SPA calls retrieve() directly if this endpoint is unavailable.",
  });
};

export const POST: APIRoute = async ({ request }) => {
  let body: RecommendRequestBody;
  try {
    body = (await request.json()) as RecommendRequestBody;
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }

  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query) {
    return json({ error: "Missing or empty `query`." }, 400);
  }

  // Hard cap k for safety.
  const rawK = typeof body.k === "number" ? body.k : Number.parseInt(String(body.k ?? "6"), 10);
  const k = Math.min(20, Math.max(1, Number.isFinite(rawK) && rawK > 0 ? rawK : 6));

  const categories =
    typeof body.category === "string" && body.category.length > 0 ? [body.category] : undefined;

  const hits = retrieve(query, {
    k,
    categories: categories as RetrievalHit["provider"]["category"][] | undefined,
  });

  return json(
    formatRecommendOutput(
      query,
      hits,
      (names) => `stack add ${names.join(" ")} (or supply your own list).`,
    ),
  );
};
