// Lazy-import entry point for the teardown telemetry emit. @ashlr/stack-
// core/telemetry is also imported statically by commands/telemetry.ts, so an
// `import()` of it made it both a split entry point and part of a shared
// chunk; Bun 1.2.0, the oldest supported Bun, bundles that into a chunk that
// exports a name twice, which Node refuses to load. Nothing but src/index.ts
// imports this file, and only with `import()`.
import { emit as emitImpl } from "@ashlr/stack-core/telemetry";

export const emit = emitImpl;
