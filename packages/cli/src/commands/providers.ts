import { PROVIDER_CATEGORIES } from "@ashlr/stack-core/catalog";
import { getProvider, listProviderNames } from "@ashlr/stack-core/providers";
import { defineCommand } from "citty";
import { EXIT_CODES } from "../exit-codes.ts";
import { closestName } from "../lib/unknown-flags.ts";
import { colors, intro, outroError } from "../ui.ts";

interface ProviderRow {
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
interface ProvidersReport {
  schema: "ashlr.stack.providers/v1";
  category: string | null;
  total: number;
  providers: ProviderRow[];
  unavailable: string[];
}

/** Provider modules name their category in lower case ("database"). */
const CATEGORIES = PROVIDER_CATEGORIES.map((c) => c.toLowerCase());

/** The provider category matching `input` in any case, or null. */
function resolveCategory(input: string): string | null {
  const wanted = input.trim().toLowerCase();
  return CATEGORIES.find((c) => c === wanted) ?? null;
}

export function unknownCategoryMessage(input: string): string {
  const near = closestName(input, CATEGORIES);
  const hint = near ? ` Did you mean ${near}?` : "";
  return `Unknown category "${input}" (not in the Stack catalog).${hint} Valid categories: ${CATEGORIES.join(", ")}. Run \`stack providers --category ${near ?? "database"}\` or \`stack providers\`.`;
}

async function buildProvidersReport(category?: string): Promise<ProvidersReport> {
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

export const providersCommand = defineCommand({
  meta: { name: "providers", description: "List every curated provider Stack can wire up." },
  args: {
    category: {
      type: "string",
      description: `Only this category, any case (${CATEGORIES.join(", ")}).`,
      required: false,
    },
    json: {
      type: "boolean",
      description: "Emit machine-readable JSON (schema ashlr.stack.providers/v1).",
    },
  },
  async run({ args }) {
    let category: string | undefined;
    if (args.category !== undefined) {
      const match = resolveCategory(String(args.category));
      if (!match) {
        const message = unknownCategoryMessage(String(args.category));
        if (args.json) {
          console.log(JSON.stringify({ error: message }));
          process.exitCode = EXIT_CODES.ERROR;
          return;
        }
        outroError(message);
        return;
      }
      category = match;
    }
    if (args.json) {
      process.stdout.write(`${JSON.stringify(await buildProvidersReport(category), null, 2)}\n`);
      return;
    }

    intro("stack providers");
    const names = listProviderNames();
    const byCategory: Record<
      string,
      Array<{ name: string; displayName: string; auth: string }>
    > = {};
    // Load failures are skipped: the registry is authoritative.
    const loaded = await Promise.allSettled(names.map((name) => getProvider(name)));
    for (const result of loaded) {
      if (result.status === "rejected") continue;
      const p = result.value;
      if (category && p.category !== category) continue;
      if (!byCategory[p.category]) byCategory[p.category] = [];
      byCategory[p.category].push({
        name: p.name,
        displayName: p.displayName,
        auth: p.authKind,
      });
    }

    const categories = Object.keys(byCategory).sort();
    console.log();
    for (const cat of categories) {
      console.log(`  ${colors.bold(cat)}`);
      for (const p of byCategory[cat]) {
        console.log(
          `    ${colors.cyan("·")} ${p.name.padEnd(12)} ${colors.dim(`(${p.auth})`)}  ${p.displayName}`,
        );
      }
      console.log();
    }
    const shown = category ? (byCategory[category]?.length ?? 0) : names.length;
    const scope = category ? `in ${category}` : "total";
    console.log(colors.dim(`  ${shown} providers ${scope}. Add one with: stack add <name>`));
    console.log();
  },
});
