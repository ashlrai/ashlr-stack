import { type StackConfig, readConfig } from "@ashlr/stack-core/config";
import { errorMessage } from "@ashlr/stack-core/errors";
import { formatJson } from "@ashlr/stack-core/json-file";
import { getProvider } from "@ashlr/stack-core/providers";
import { defineCommand } from "citty";
import { EXIT_CODES } from "../exit-codes.ts";
import { colors, intro, outro } from "../ui.ts";

/**
 * Stable machine shape for `stack deps --json`. Fields may be added but
 * existing ones must not change meaning. Secret *names* only, never values.
 * Services whose provider is not in the registry are listed in `unresolved`
 * (the human graph omits them) but still count toward `totals`.
 */
interface DepsReport {
  schema: "ashlr.stack.deps/v1";
  project_id: string | null;
  template: string | null;
  categories: Array<{
    category: string;
    services: Array<{
      name: string;
      provider: string;
      displayName: string;
      secrets: string[];
      mcp: string | null;
    }>;
  }>;
  unresolved: string[];
  totals: { services: number; secrets: number; mcp: number };
}

export async function buildDepsReport(config: StackConfig): Promise<DepsReport> {
  const services = Object.entries(config.services);
  const byCategory = new Map<string, DepsReport["categories"][number]["services"]>();
  const unresolved: string[] = [];
  for (const [name, entry] of services) {
    try {
      const p = await getProvider(entry.provider);
      const list = byCategory.get(p.category) ?? [];
      list.push({
        name,
        provider: entry.provider,
        displayName: p.displayName,
        secrets: [...(entry.secrets ?? [])],
        mcp: entry.mcp ?? null,
      });
      byCategory.set(p.category, list);
    } catch {
      unresolved.push(name);
    }
  }
  return {
    schema: "ashlr.stack.deps/v1",
    project_id: config.stack.project_id ?? null,
    template: config.stack.template ?? null,
    categories: [...byCategory.keys()]
      .sort()
      .map((category) => ({ category, services: byCategory.get(category) ?? [] })),
    unresolved,
    totals: {
      services: services.length,
      secrets: services.reduce((acc, [, e]) => acc + (e.secrets?.length ?? 0), 0),
      mcp: services.filter(([, e]) => e.mcp).length,
    },
  };
}

/**
 * `stack deps` — render an ASCII dependency graph of the services Stack has
 * wired up for the current project, grouped by category and annotated with
 * their secret slots. Good for onboarding a new developer ("here's what the
 * stack looks like") and for sanity-checking templates.
 */
export const depsCommand = defineCommand({
  meta: {
    name: "deps",
    description: "Show the service dependency graph for this stack.",
  },
  args: {
    json: {
      type: "boolean",
      description: "Emit machine-readable JSON (schema ashlr.stack.deps/v1).",
    },
  },
  async run({ args }) {
    if (args.json) {
      let config: StackConfig;
      try {
        config = await readConfig();
      } catch (err) {
        process.stdout.write(`${JSON.stringify({ error: errorMessage(err) })}\n`);
        process.exit(EXIT_CODES.ERROR);
      }
      process.stdout.write(formatJson(await buildDepsReport(config)));
      return;
    }

    intro("stack deps");
    const config = await readConfig();
    const report = await buildDepsReport(config);
    if (report.totals.services === 0) {
      outro(
        colors.dim("No services yet. Add one with `stack add <provider>` (see `stack providers`)."),
      );
      return;
    }

    console.log();
    console.log(`  ${colors.bold(config.stack.project_id)}`);
    if (report.template) {
      console.log(`  ${colors.dim("template:")} ${report.template}`);
    }
    console.log();

    const { categories } = report;
    for (let i = 0; i < categories.length; i += 1) {
      const { category, services } = categories[i];
      const isLast = i === categories.length - 1;
      const branch = isLast ? "└──" : "├──";
      const cont = isLast ? "   " : "│  ";
      console.log(`  ${branch} ${colors.bold(category)}`);
      for (let j = 0; j < services.length; j += 1) {
        const item = services[j];
        const subLast = j === services.length - 1;
        const subBranch = subLast ? "└──" : "├──";
        const subCont = subLast ? "   " : "│  ";
        const mcpTag = item.mcp ? colors.cyan(` mcp:${item.mcp}`) : "";
        console.log(`  ${cont} ${subBranch} ${colors.green("●")} ${item.displayName}${mcpTag}`);
        for (const secret of item.secrets) {
          console.log(`  ${cont} ${subCont} ${colors.dim("·")} ${colors.dim(secret)}`);
        }
      }
      if (!isLast) console.log("  │");
    }
    if (categories.length > 0) console.log();

    // The footer counts every service, so say which ones the graph leaves out.
    for (const name of report.unresolved) {
      console.log(
        `  ${colors.yellow("!")} ${name}: unknown provider "${config.services[name].provider}", not in the graph. Run \`stack providers\` for the supported names.`,
      );
    }
    if (report.unresolved.length > 0) console.log();

    const { totals } = report;
    outro(
      colors.dim(
        `${totals.services} services · ${totals.secrets} secrets · ${totals.mcp} MCP server(s)`,
      ),
    );
  },
});
