/**
 * The json-file helpers local-tools.ts loads per call, behind a module of its
 * own. json-file is also imported statically by other lazily loaded chunks
 * (config, registry), so an `await import()` of it made one module both a split
 * entry point and part of a shared chunk; Bun 1.2.0, the oldest supported
 * Bun, built that into a chunk that exports the same name twice, which Node
 * refuses to load. Only local-tools.ts imports this file, and only lazily.
 */
import { formatJson } from "@ashlr/stack-core/json-file";

export const jsonFile = { formatJson };
