import type { RetrievalHit } from "@ashlr/stack-core/ai/catalog-index";
import type { Recipe } from "@ashlr/stack-core/ai/recipe";
import { PROVIDER_CATEGORIES } from "@ashlr/stack-core/catalog";
import {
  type RecommendOutput,
  type RecommendOutputHit,
  buildRecommendReport,
} from "@ashlr/stack-core/reports";
import { defineCommand } from "citty";
import { EXIT_CODES } from "../exit-codes.ts";
import { colors, intro, outro, outroError } from "../ui.ts";

/**
 * `stack recommend` — free-text → curated providers.
 *
 * Three execution paths:
 *   1. Default  — pure BM25 retrieval. Instant, zero-IO, no LLM. The shape
 *      Claude consumes via the `stack_recommend` MCP tool.
 *   2. `--save` — also freezes the result to `.stack/recipes/<id>.toml` so
 *      the user can follow up with `stack apply <id>`.
 *   3. `--synth` — pipes the retrieval candidates into the local SLM backend
 *      (LM Studio / Ollama via OpenAI-compatible HTTP) and swaps the
 *      retrieval-only rationales for model-authored ones. No-ops gracefully
 *      when neither endpoint is reachable.
 *
 * Output modes:
 *   - default: human-readable list, grouped by category
 *   - --json: machine-readable blob (used by the MCP server + site /api)
 */

function buildCatalogContext(hits: RetrievalHit[]): string {
  return hits
    .map(
      (h) =>
        `- ${h.provider.name} (${h.provider.category}): ${h.provider.blurb} [secrets: ${h.provider.secrets.join(", ")}]`,
    )
    .join("\n");
}

async function trySynth(
  query: string,
  hits: RetrievalHit[],
): Promise<{
  rationales: Map<string, string>;
  note?: string;
  backend: string;
  mode: "synth" | "mcp-delegated";
} | null> {
  // `--synth`-only graph: keep the inference backend (and its circuit
  // breaker / cost tracker modules) out of the default retrieval path.
  const { NoInferenceBackendError, getInferenceBackend } = await import(
    "@ashlr/stack-core/ai/inference"
  );
  try {
    const backend = await getInferenceBackend({ preferLocal: true });
    const result = await backend.infer({
      query,
      catalogContext: buildCatalogContext(hits),
    });
    const rationales = new Map<string, string>();
    for (const p of result.recipe?.providers ?? []) {
      if (p.rationale) rationales.set(p.name, p.rationale);
    }
    return {
      rationales,
      note: result.recipe?.notes,
      backend: backend.name,
      mode: result.mode,
    };
  } catch (err) {
    if (err instanceof NoInferenceBackendError) return null;
    throw err;
  }
}

export const recommendCommand = defineCommand({
  meta: {
    name: "recommend",
    description: "Pick the right providers for what you're building (AI-assisted).",
  },
  args: {
    query: {
      type: "positional",
      description: "Free-text description of the project (in quotes).",
      required: false,
    },
    k: {
      type: "string",
      description: "Max results to return (default 6).",
      required: false,
    },
    category: {
      type: "string",
      description: `Restrict to a single category, any case (${PROVIDER_CATEGORIES.join(", ")}).`,
      required: false,
    },
    json: {
      type: "boolean",
      description: "Machine-readable JSON output.",
      required: false,
    },
    save: {
      type: "boolean",
      description:
        "Persist the result as .stack/recipes/<id>.toml so you can run `stack apply <id>`.",
      required: false,
    },
    synth: {
      type: "boolean",
      description:
        "Call the local SLM (LM Studio / Ollama) to synthesize rationales. Silently falls back to retrieval-only when no endpoint is reachable.",
      required: false,
    },
  },
  async run({ args, rawArgs }) {
    const built = buildRecommendReport({
      query: typeof args.query === "string" ? args.query : "",
      k: args.k,
      category: args.category,
      rawArgs,
    });
    if (!built.ok) {
      if (built.reason === "query") {
        // No query is a usage error, not an empty result: exit 1 so an agent or
        // script does not read "no hits" as "nothing in the catalog fits".
        if (args.json) {
          console.log(JSON.stringify(built.output, null, 2));
          process.exitCode = EXIT_CODES.ERROR;
          return;
        }
        intro("stack recommend");
        console.log(
          colors.dim('  Usage: stack recommend "B2B SaaS with auth, AI, and payments"\n'),
        );
        outroError(
          'No query, nothing to recommend. Describe what you are building: `stack recommend "B2B SaaS with auth, AI, and payments"`.',
        );
        return;
      }
      if (args.json) {
        console.error(built.message);
        process.exit(EXIT_CODES.ERROR);
      }
      outroError(built.message);
      return;
    }

    const { hits, query } = built;
    const output = built.output;

    let synthOutcome: Awaited<ReturnType<typeof trySynth>> = null;
    if (args.synth && hits.length > 0) {
      synthOutcome = await trySynth(query, hits);
      // Prefer synth-authored rationales over raw matched-term strings.
      if (synthOutcome) {
        output.hits = output.hits.map((h) => ({
          ...h,
          rationale: synthOutcome?.rationales.get(h.name) ?? h.rationale,
        }));
        output.inference = {
          mode: synthOutcome.mode,
          backend: synthOutcome.backend,
          note: synthOutcome.note,
        };
      }
    }

    let recipeInfo: RecommendOutput["recipe"];
    if (args.save && hits.length > 0) {
      const { recipeFromRetrieval, writeRecipe } = await import("@ashlr/stack-core/ai/recipe");
      const recipe: Recipe = recipeFromRetrieval(query, hits, output.guidance);
      if (synthOutcome) {
        recipe.providers = recipe.providers.map((p) => ({
          ...p,
          rationale: synthOutcome?.rationales.get(p.name) ?? p.rationale,
        }));
      }
      const path = await writeRecipe(recipe);
      recipeInfo = { id: recipe.id, path };
      output.recipe = recipeInfo;
    }

    if (args.json) {
      console.log(JSON.stringify(output, null, 2));
      return;
    }

    const outputHits: RecommendOutputHit[] = output.hits;
    intro("stack recommend");
    console.log(colors.dim(`  query: ${query}\n`));
    if (hits.length === 0) {
      console.log(`${colors.yellow("  No strong matches.")}\n`);
      console.log(colors.dim(`  ${output.guidance}\n`));
      outro("Try a more specific query.");
      return;
    }
    for (const hit of outputHits) {
      const scoreTag = colors.dim(`(${hit.score.toFixed(2)})`);
      console.log(
        `  ${colors.green("●")} ${colors.bold(hit.displayName)}  ${colors.cyan(hit.category)}  ${scoreTag}`,
      );
      console.log(`    ${colors.dim(hit.blurb)}`);
      if (hit.rationale) {
        console.log(`    ${colors.dim("why:")} ${hit.rationale}`);
      }
      console.log(`    ${colors.dim("add with:")} ${colors.reset("stack add ")}${hit.name}`);
      console.log();
    }
    if (synthOutcome?.note) {
      console.log(colors.dim(`  notes: ${synthOutcome.note}\n`));
    }
    console.log(colors.dim(`  ${output.guidance}`));
    if (recipeInfo) {
      console.log();
      console.log(
        `${colors.dim("  Saved recipe:")} ${colors.bold(recipeInfo.id)}   ${colors.dim(`(${recipeInfo.path})`)}`,
      );
      console.log(colors.dim("  Apply with:  ") + colors.reset(`stack apply ${recipeInfo.id}`));
    } else {
      console.log();
      console.log(
        colors.dim("  Tip: rerun with `--save` to freeze as a recipe for `stack apply`."),
      );
    }
    outro("Tell Claude or run `stack add <name>` to continue.");
  },
});
