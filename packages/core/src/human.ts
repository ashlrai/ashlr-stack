/**
 * Human-formatted `stack status` text, shared by the CLI commands and the MCP
 * server (`stack list` lives in list.ts). The MCP server used to spawn the CLI (a fresh
 * Node boot, ~200 ms) for every non-JSON call; with the renderers here it
 * serves them in-process. The CLI passes its picocolors; the server passes
 * `plain`, which matches what a piped child printed.
 */

import { type Paint, plain } from "./list.ts";
import { formatNextStep } from "./next-step.ts";
import { type LoadedStatus, STATUS_CHECK_TIMEOUT_MS, buildStatusReport } from "./status.ts";

const TIMED_OUT = `(timed out after ${STATUS_CHECK_TIMEOUT_MS / 1000}s)`;

function phantomDetail(loaded: LoadedStatus): string {
  if (loaded.installedError === "timeout") return `unknown ${TIMED_OUT}`;
  if (!loaded.phantomInstalled) return "not installed";
  if (loaded.secretCountError === "timeout") return `vault count unknown ${TIMED_OUT}`;
  return `${loaded.secretCount ?? 0} secrets in vault`;
}

/** Human lines for `stack status`, one `console.log` each. */
export function statusLines(loaded: LoadedStatus, c: Paint = plain): string[] {
  const { hasStack, config, phantomInstalled } = loaded;
  const dot = (ok: boolean) => (ok ? c.green("●") : c.red("●"));
  const serviceCount = Object.keys(config?.services ?? {}).length;
  const lines = [
    "",
    c.bold("  Ashlr Stack"),
    "",
    `  ${dot(hasStack)} .stack.toml       ${hasStack ? c.dim(config?.stack.project_id as string) : c.dim(loaded.projectRoot ? `missing here — project root is ${loaded.projectRoot}` : "missing — run `stack init`")}`,
    `  ${dot(phantomInstalled)} phantom           ${c.dim(phantomDetail(loaded))}`,
    `  ${dot(hasStack && serviceCount > 0)} services          ${c.dim(`${serviceCount} configured`)}`,
    "",
  ];
  if (config) {
    for (const [name, entry] of Object.entries(config.services)) {
      lines.push(`    ${c.cyan("·")} ${name.padEnd(14)} ${c.dim(entry.resource_id ?? "-")}`);
    }
    lines.push("");
  }
  lines.push(`  ${formatNextStep(buildStatusReport(loaded).next_step)}`, "");
  return lines;
}
