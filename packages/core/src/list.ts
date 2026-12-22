/**
 * The `stack list` report and renderer. Kept apart from reports.ts (provider
 * catalog, retrieval) and human.ts (status, phantom) so `stack list` and
 * `stack status` load neither: this module imports only config types.
 */

import type { StackConfig } from "./config.ts";

/**
 * The per-service record in the `ashlr.stack.list/v1` and
 * `ashlr.stack.status/v1` machine reports. Both commands must emit identical
 * service objects — fields may be added but existing ones must not change
 * meaning. Secret *names* only, never values.
 */
export interface ServiceReportEntry {
  name: string;
  provider: string;
  resource_id: string | null;
  region: string | null;
  secrets: string[];
  mcp: string | null;
}

/** Normalize a config's services map into the stable report shape. */
export function serviceReportEntries(config: StackConfig | undefined): ServiceReportEntry[] {
  return Object.entries(config?.services ?? {}).map(([name, entry]) => ({
    name,
    provider: entry.provider,
    resource_id: entry.resource_id ?? null,
    region: entry.region ?? null,
    secrets: [...(entry.secrets ?? [])],
    mcp: entry.mcp ?? null,
  }));
}

/**
 * Stable machine shape for `stack list --json`. Fields may be added but
 * existing ones must not change meaning. Secret *names* only, never values.
 */
export interface ListReport {
  schema: "ashlr.stack.list/v1";
  project_id: string | null;
  template: string | null;
  services: ServiceReportEntry[];
}

export function buildListReport(config: StackConfig): ListReport {
  return {
    schema: "ashlr.stack.list/v1",
    project_id: config.stack.project_id ?? null,
    template: config.stack.template ?? null,
    services: serviceReportEntries(config),
  };
}

/** The subset of picocolors the renderers use. */
export interface Paint {
  bold(s: string): string;
  dim(s: string): string;
  green(s: string): string;
  red(s: string): string;
  yellow(s: string): string;
  cyan(s: string): string;
}

const identity = (s: string): string => s;
export const plain: Paint = {
  bold: identity,
  dim: identity,
  green: identity,
  red: identity,
  yellow: identity,
  cyan: identity,
};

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
