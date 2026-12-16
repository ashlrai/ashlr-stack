import { closestName } from "./unknown-flags.ts";

/**
 * The error for a service name that is not in .stack.toml. Names what is
 * configured (or says nothing is), suggests a close typo, and names the exact
 * command to run next so the caller does not have to guess.
 */
export function notInStackMessage(
  service: string,
  configured: string[],
  command?: "info" | "remove" | "open",
): string {
  if (configured.length === 0) {
    return `${service} is not in this stack, which has no services yet. Add one with \`stack add <provider>\` (see \`stack providers\`).`;
  }
  const near = closestName(service, configured);
  const hint = near
    ? ` Did you mean ${near}?${command ? ` Run \`stack ${command} ${near}\`.` : ""}`
    : "";
  const next =
    near && command
      ? ""
      : " Run `stack list` to inspect configured services, or `stack add <provider>` to add one.";
  return `${service} is not in this stack.${hint} Configured services: ${[...configured].sort().join(", ")}.${next}`;
}
