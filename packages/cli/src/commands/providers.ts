import { jsonError } from "@ashlr/stack-core/errors";
import { formatJson } from "@ashlr/stack-core/json-file";
import {
  PROVIDER_CATEGORY_NAMES as CATEGORIES,
  buildProvidersReport,
  resolveProviderCategory,
  unknownCategoryMessage,
} from "@ashlr/stack-core/reports";
import { defineCommand } from "citty";
import { EXIT_CODES } from "../exit-codes.ts";
import { colors, intro, outroError } from "../ui.ts";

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
      const match = resolveProviderCategory(String(args.category));
      if (!match) {
        const message = unknownCategoryMessage(String(args.category));
        if (args.json) {
          console.log(JSON.stringify(jsonError(message)));
          process.exitCode = EXIT_CODES.ERROR;
          return;
        }
        outroError(message);
        return;
      }
      category = match;
    }
    const report = await buildProvidersReport(category);
    if (args.json) {
      process.stdout.write(formatJson(report));
      return;
    }

    intro("stack providers");
    const byCategory: Record<
      string,
      Array<{ name: string; displayName: string; auth: string }>
    > = {};
    for (const p of report.providers) {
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
    const scope = category ? `in ${category}` : "total";
    console.log(colors.dim(`  ${report.total} providers ${scope}. Add one with: stack add <name>`));
    console.log();
  },
});
