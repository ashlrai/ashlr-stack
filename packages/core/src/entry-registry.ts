// Lazy-import entry point for the project registry. registry.ts is also
// imported statically by the CLI's doctor and projects commands, so an
// `import()` of it made it both a split entry point and part of a shared
// chunk; Bun 1.2.0, the oldest supported Bun, bundles that into a chunk that
// exports a name twice, which Node refuses to load. Nothing but config.ts and
// reports.ts import this file, and only with `import()`.
import {
  listProjects as listProjectsImpl,
  registerProject as registerProjectImpl,
} from "./registry.ts";

export const registerProject = registerProjectImpl;
export const listProjects = listProjectsImpl;
