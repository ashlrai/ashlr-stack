import { formatJson } from "@ashlr/stack-core/json-file";
import { formatNextStep } from "@ashlr/stack-core/next-step";
import {
  type LoadedStatus,
  STATUS_CHECK_TIMEOUT_MS,
  buildStatusReport,
  loadStatus,
} from "@ashlr/stack-core/status";
import { defineCommand } from "citty";
import { exitWithJsonError } from "../lib/json-error.ts";
import { colors } from "../ui.ts";

const TIMED_OUT = `(timed out after ${STATUS_CHECK_TIMEOUT_MS / 1000}s)`;

function phantomDetail(loaded: LoadedStatus): string {
  if (loaded.installedError === "timeout") return `unknown ${TIMED_OUT}`;
  if (!loaded.phantomInstalled) return "not installed";
  if (loaded.secretCountError === "timeout") return `vault count unknown ${TIMED_OUT}`;
  return `${loaded.secretCount ?? 0} secrets in vault`;
}

/** Human lines in the historical order. `console.log` prints each one. */
export function statusLines(loaded: LoadedStatus): string[] {
  const { hasStack, config, phantomInstalled } = loaded;
  const lines = [
    "",
    colors.bold("  Ashlr Stack"),
    "",
    `  ${statusDot(hasStack)} .stack.toml       ${hasStack ? colors.dim(config?.stack.project_id) : colors.dim("missing — run `stack init`")}`,
    `  ${statusDot(phantomInstalled)} phantom           ${colors.dim(phantomDetail(loaded))}`,
    `  ${statusDot(hasStack && Object.keys(config?.services ?? {}).length > 0)} services          ${colors.dim(`${Object.keys(config?.services ?? {}).length} configured`)}`,
    "",
  ];
  if (config) {
    for (const [name, entry] of Object.entries(config.services)) {
      lines.push(
        `    ${colors.cyan("·")} ${name.padEnd(14)} ${colors.dim(entry.resource_id ?? "-")}`,
      );
    }
    lines.push("");
  }
  lines.push(`  ${formatNextStep(buildStatusReport(loaded).next_step)}`, "");
  return lines;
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

function statusDot(ok: boolean): string {
  return ok ? colors.green("●") : colors.red("●");
}
