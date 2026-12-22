import { statusLines as renderStatusLines } from "@ashlr/stack-core/human";
import { formatJson } from "@ashlr/stack-core/json-file";
import { type LoadedStatus, buildStatusReport, loadStatus } from "@ashlr/stack-core/status";
import { defineCommand } from "citty";
import { exitWithJsonError } from "../lib/json-error.ts";
import { colors } from "../ui.ts";

/** Human lines in the historical order. `console.log` prints each one. */
export function statusLines(loaded: LoadedStatus): string[] {
  return renderStatusLines(loaded, colors);
}

export const statusCommand = defineCommand({
  meta: { name: "status", description: "Show stack health at a glance." },
  args: {
    json: {
      type: "boolean",
      description: "Emit machine-readable JSON (schema ashlr.stack.status/v1).",
    },
  },
  async run({ args }) {
    let loaded: LoadedStatus;
    try {
      loaded = await loadStatus();
    } catch (err) {
      if (args.json) {
        exitWithJsonError(err);
      }
      throw err;
    }

    if (args.json) {
      const report = buildStatusReport({
        config: loaded.config,
        ...(loaded.projectRoot ? { projectRoot: loaded.projectRoot } : {}),
        phantomInstalled: loaded.phantomInstalled,
        secretCount: loaded.secretCount,
        ...(loaded.secretCountError ? { secretCountError: loaded.secretCountError } : {}),
        ...(loaded.installedError ? { installedError: loaded.installedError } : {}),
      });
      process.stdout.write(formatJson(report));
      return;
    }

    for (const line of statusLines(loaded)) console.log(line);
  },
});
