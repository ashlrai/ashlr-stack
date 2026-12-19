// Lazy-import entry point for `stack doctor`. commands/doctor.ts is also
// imported statically by commands/apply.ts, so an `import()` of it made it
// both a split entry point and part of a shared chunk; Bun 1.2.0, the oldest
// supported Bun, bundles that into a chunk that exports a name twice, which
// Node refuses to load. Nothing but the command table in src/index.ts imports
// this file, and only with `import()`.
import { doctorCommand as doctorCommandImpl } from "./doctor.ts";

export const doctorCommand = doctorCommandImpl;
