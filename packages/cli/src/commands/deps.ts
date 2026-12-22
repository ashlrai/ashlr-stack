import { type StackConfig, readConfig } from "@ashlr/stack-core/config";
import { jsonError } from "@ashlr/stack-core/errors";
import { formatJson } from "@ashlr/stack-core/json-file";
import { buildDepsReport, depsHuman } from "@ashlr/stack-core/reports";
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
        process.stdout.write(`${JSON.stringify(jsonError(err))}\n`);
        process.exit(EXIT_CODES.ERROR);
      }
      process.stdout.write(formatJson(await buildDepsReport(config)));
      return;
    }

    intro("stack deps");
    const config = await readConfig();
    const body = depsHuman(await buildDepsReport(config), config, colors);
    for (const line of body.lines) console.log(line);
    if (body.outro) outro(colors.dim(body.outro));
  },
});
