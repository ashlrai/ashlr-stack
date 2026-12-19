import { resolveConfigPath } from "@ashlr/stack-core/config";
import { ConfigNotFoundError, closestName } from "@ashlr/stack-core/errors";
import { listTemplates } from "@ashlr/stack-core/templates";

/**
 * The error for a command run outside a project. Names the path Stack looked
 * at, so a wrong working directory is visible before anyone runs `stack init`.
 */
export function noConfigMessage(): string {
  return new ConfigNotFoundError(resolveConfigPath()).message;
}

/** The error for a template name that is not bundled, with the nearest name. */
export function unknownTemplateMessage(name: string): string {
  const near = closestName(name, listTemplates());
  const hint = near ? ` Did you mean ${near}?` : "";
  return `Unknown template: ${name}.${hint} Run \`stack templates list\` for the names.`;
}

/** `stack remove` with no service and no --all/--allOrphans. */
export const REMOVE_NEEDS_TARGET =
  "Missing service name, so nothing was removed. Run `stack remove <service>` (names are in `stack list`), `stack remove --all` for every service, or `stack remove --allOrphans` for drift.";

/**
 * The error for a service name that is not in .stack.toml. Names what is
 * configured (or says nothing is), so the caller can retry with a real name
 * instead of running `stack list` first.
 */
export function notInStackMessage(service: string, configured: string[]): string {
  if (configured.length === 0) {
    return `${service} is not in this stack, which has no services yet. Add one with \`stack add <provider>\` (see \`stack providers\`).`;
  }
  // Case-insensitive, within two edits: `Supabase` and `supabse` both name supabase.
  const near = closestName(service, configured);
  const hint = near ? ` Did you mean ${near}?` : "";
  return `${service} is not in this stack.${hint} Configured services: ${[...configured].sort().join(", ")}.`;
}
