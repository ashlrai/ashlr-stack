// Lazy-import entry point for citty. citty is also imported statically by
// every command module, so an `import()` of it made it both a split entry
// point and part of a shared chunk; Bun 1.2.0, the oldest supported Bun,
// bundles that into a chunk that exports a name twice, which Node refuses to
// load. Nothing but src/index.ts imports this file, and only with `import()`.
import { defineCommand as defineCommandImpl } from "citty";

export const defineCommand = defineCommandImpl;
