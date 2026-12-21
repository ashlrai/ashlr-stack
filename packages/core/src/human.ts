/**
 * Human-formatted `stack list` and `stack status` text, shared by the CLI
 * commands and the MCP server. The MCP server used to spawn the CLI (a fresh
 * Node boot, ~200 ms) for every non-JSON call; with the renderers here it
 * serves them in-process. The CLI passes its picocolors; the server passes
 * `plain`, which matches what a piped child printed.
 */

import type { StackConfig } from "./config.ts";
import { formatNextStep } from "./next-step.ts";
import { type LoadedStatus, STATUS_CHECK_TIMEOUT_MS, buildStatusReport } from "./status.ts";

/** The subset of picocolors the renderers use. */
export interface Paint {
  bold(s: string): string;
  dim(s: string): string;
  green(s: string): string;
  red(s: string): string;
  cyan(s: string): string;
}

const identity = (s: string): string => s;
export const plain: Paint = {
  bold: identity,
  dim: identity,
  green: identity,
  red: identity,
  cyan: identity,
};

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
    `  ${dot(hasStack)} .stack.toml       ${hasStack ? c.dim(config?.stack.project_id as string) : c.dim("missing — run `stack init`")}`,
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

/** Human lines for `stack list`, one `console.log` each. */
export function listLines(config: StackConfig, c: Paint = plain): string[] {
  const entries = Object.entries(config.services);
  if (entries.length === 0) return [c.dim("No services yet. Try `stack add supabase`.")];
  const lines = [
    "",
    c.bold(`  ${config.stack.project_id}  `) + c.dim(`(${entries.length} services)`),
    "",
  ];
  for (const [name, entry] of entries) {
    const mcp = entry.mcp ? c.cyan(` mcp:${entry.mcp}`) : "";
    const region = entry.region ? c.dim(` @${entry.region}`) : "";
    lines.push(
      `  ${c.green("●")} ${c.bold(name)}${region}${mcp}`,
      `    ${c.dim("resource:")} ${entry.resource_id ?? "-"}   ${c.dim("secrets:")} ${entry.secrets.join(", ") || "-"}`,
    );
  }
  lines.push("");
  return lines;
}
