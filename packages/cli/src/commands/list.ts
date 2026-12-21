import { type StackConfig, readConfig } from "@ashlr/stack-core/config";
import { listLines } from "@ashlr/stack-core/human";
import { formatJson } from "@ashlr/stack-core/json-file";
import { buildListReport } from "@ashlr/stack-core/reports";
import { defineCommand } from "citty";
import { exitWithJsonError } from "../lib/json-error.ts";
import { colors } from "../ui.ts";

export const listCommand = defineCommand({
  meta: { name: "list", description: "List services configured in this stack." },
  args: {
    json: {
      type: "boolean",
      description: "Emit machine-readable JSON (schema ashlr.stack.list/v1).",
    },
  },
  async run({ args }) {
    if (args.json) {
      let config: StackConfig;
      try {
        config = await readConfig();
      } catch (err) {
        exitWithJsonError(err);
      }
      process.stdout.write(formatJson(buildListReport(config)));
      return;
    }

    for (const line of listLines(await readConfig(), colors)) console.log(line);
  },
});
