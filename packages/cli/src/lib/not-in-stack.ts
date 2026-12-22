import { hasConfig, readConfig, resolveConfigPath } from "@ashlr/stack-core/config";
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

/**
 * The provider behind `name` when it is a service in this stack rather than a
 * provider (`[services.db]` with `provider = "supabase"`). Commands that take
 * provider names use it to say "pass supabase", not just "unknown provider".
 */
export async function providerOfService(name: string): Promise<string | undefined> {
  try {
    if (!hasConfig()) return undefined;
    const { services } = await readConfig();
    const entry = Object.hasOwn(services, name) ? services[name] : undefined;
    return entry && entry.provider !== name ? entry.provider : undefined;
  } catch {
    return undefined;
  }
}
