/**
 * The project files exposed as MCP resources (`stack://current/<file>`).
 * Kept out of server.ts so the error messages are testable: an MCP host shows
 * them verbatim, so each says what was asked, why it failed, and what to do.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

export const RESOURCE_FILES = [".stack.toml", ".stack.local.toml", ".mcp.json"] as const;

const URI_PREFIX = "stack://current/";

/**
 * Absolute path and file name behind a resource URI, or a thrown Error whose
 * message names the valid URIs or the command that creates the missing file.
 */
export function resolveResource(uri: string, cwd: string): { rel: string; path: string } {
  const valid = RESOURCE_FILES.map((f) => `${URI_PREFIX}${f}`).join(", ");
  if (!uri.startsWith(URI_PREFIX) || uri.length === URI_PREFIX.length) {
    throw new Error(`Unknown resource "${uri}". Read one of: ${valid}.`);
  }
  const rel = uri.slice(URI_PREFIX.length);
  if (!(RESOURCE_FILES as readonly string[]).includes(rel)) {
    throw new Error(`Refusing to read "${rel}": only ${RESOURCE_FILES.join(", ")} are exposed.`);
  }
  const path = join(cwd, rel);
  if (!existsSync(path)) {
    const fix =
      rel === ".mcp.json"
        ? "Run `stack add <provider>` in the project to wire MCP servers"
        : rel === ".stack.local.toml"
          ? "Run `stack add <provider>` in the project to create it"
          : "Run `stack init` in the project to create it";
    throw new Error(
      `${rel} does not exist in ${cwd}. ${fix}, or start the server from the project directory.`,
    );
  }
  return { rel, path };
}
