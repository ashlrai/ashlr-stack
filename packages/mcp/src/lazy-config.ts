/**
 * `readConfig` for local-tools.ts, behind a module of its own for the reason
 * lazy-json-file.ts gives: config is also imported statically by other lazily
 * loaded chunks, so a direct `await import()` of it made it a split entry point
 * and a shared-chunk member at once, which Bun 1.2.0 bundles into a chunk Node
 * refuses to load. Only local-tools.ts imports this file, and only lazily.
 */
import { readConfig } from "@ashlr/stack-core/config";

export const config = { readConfig };
