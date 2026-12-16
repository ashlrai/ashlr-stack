import type { StackConfig } from "@ashlr/stack-core/config";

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
