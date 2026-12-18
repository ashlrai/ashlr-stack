import { type StackConfig, readConfig } from "@ashlr/stack-core/config";
import { explainUnexpected } from "@ashlr/stack-core/errors";
import { formatJson } from "@ashlr/stack-core/json-file";
import { buildDepsReport } from "@ashlr/stack-core/reports";
import { defineCommand } from "citty";
import { EXIT_CODES } from "../exit-codes.ts";
import { colors, intro, outro } from "../ui.ts";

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
        process.stdout.write(`${JSON.stringify({ error: explainUnexpected(err) })}\n`);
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
