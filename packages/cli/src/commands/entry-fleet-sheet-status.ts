// Lazy-import entry point for `stack fleet-sheet-status`. commands/fleet-
// sheet-status.ts is also imported statically by commands/fleet.ts, so an
// `import()` of it made it both a split entry point and part of a shared
// chunk; Bun 1.2.0, the oldest supported Bun, bundles that into a chunk that
// exports a name twice, which Node refuses to load. Nothing but the command
// table in src/index.ts imports this file, and only with `import()`.
import { fleetSheetStatusCommand as fleetSheetStatusCommandImpl } from "./fleet-sheet-status.ts";

export const fleetSheetStatusCommand = fleetSheetStatusCommandImpl;
