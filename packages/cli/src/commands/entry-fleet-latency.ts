// Lazy-import entry point for `stack fleet-latency`. commands/fleet-latency.ts
// is also imported statically by commands/fleet-lag.ts and fleet-slo.ts, so an
// `import()` of it made it both a split entry point and part of a shared
// chunk; Bun 1.2.0, the oldest supported Bun, bundles that into a chunk that
// exports a name twice, which Node refuses to load. Nothing but the command
// table in src/index.ts imports this file, and only with `import()`.
import { fleetLatencyCommand as fleetLatencyCommandImpl } from "./fleet-latency.ts";

export const fleetLatencyCommand = fleetLatencyCommandImpl;
