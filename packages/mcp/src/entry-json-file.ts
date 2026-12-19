// Lazy-import entry point for the JSON formatter local-tools.ts uses per call.
// @ashlr/stack-core/json-file is also imported statically by config and
// registry, so an `import()` of it made it both a split entry point and part
// of a shared chunk; Bun 1.2.0, the oldest supported Bun, bundles that into a
// chunk that exports a name twice, which Node refuses to load. Nothing but
// local-tools.ts imports this file, and only with `import()`.
import { formatJson as formatJsonImpl } from "@ashlr/stack-core/json-file";

export const formatJson = formatJsonImpl;
