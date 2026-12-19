// Lazy-import entry point for the template catalog. templates.ts is also
// imported statically by the CLI's init, templates and completion commands, so
// an `import()` of it made it both a split entry point and part of a shared
// chunk; Bun 1.2.0, the oldest supported Bun, bundles that into a chunk that
// exports a name twice, which Node refuses to load. Nothing but reports.ts
// imports this file, and only with `import()`.
import {
  listTemplates as listTemplatesImpl,
  loadTemplate as loadTemplateImpl,
} from "./templates.ts";

export const listTemplates = listTemplatesImpl;
export const loadTemplate = loadTemplateImpl;
