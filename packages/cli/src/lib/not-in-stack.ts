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

export { notInStackMessage } from "@ashlr/stack-core/errors";
