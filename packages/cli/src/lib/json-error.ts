import { jsonError } from "@ashlr/stack-core/errors";
import { EXIT_CODES } from "../exit-codes.ts";

/**
 * Typed failure payload for `--json` commands, so an agent can tell a failure
 * from a report by `schema` alone. `error` keeps its old meaning.
 * The shape itself lives in `@ashlr/stack-core/errors` (the MCP server emits
 * the same payload); re-exported here for existing callers.
 */
export { jsonError };
export type { JsonError } from "@ashlr/stack-core/errors";

/** Print the error payload on stdout and exit 1. */
export function exitWithJsonError(err: unknown): never {
  process.stdout.write(`${JSON.stringify(jsonError(err))}\n`);
  process.exit(EXIT_CODES.ERROR);
}
