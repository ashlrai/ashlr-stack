// Lazy-import entry point for `readConfig` in local-tools.ts.
// @ashlr/stack-core/config is also imported statically by registry and
// pipeline, so an `import()` of it made it both a split entry point and part
// of a shared chunk; Bun 1.2.0, the oldest supported Bun, bundles that into a
// chunk that exports a name twice, which Node refuses to load. Nothing but
// local-tools.ts imports this file, and only with `import()`.
import { readConfig as readConfigImpl } from "@ashlr/stack-core/config";

export const readConfig = readConfigImpl;
