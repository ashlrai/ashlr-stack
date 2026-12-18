import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The per-user Stack state directory, `~/.ashlr/stack`: telemetry's
 * `config.json`, the update-check cache. The one place this is spelled out.
 */
export function stackConfigDir(): string {
  return join(homedir(), ".ashlr", "stack");
}

/**
 * Absolute-path test for `platform`, even when evaluated on another OS: a
 * Windows drive or UNC path stays absolute when this runs under POSIX.
 */
export function isAbsolutePathLike(
  path: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === "win32") return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
  return path.startsWith("/");
}
