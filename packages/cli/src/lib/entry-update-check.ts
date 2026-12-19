// Lazy-import entry point for the update check. lib/update-check.ts is also
// imported statically by commands/upgrade.ts, so an `import()` of it made it
// both a split entry point and part of a shared chunk; Bun 1.2.0, the oldest
// supported Bun, bundles that into a chunk that exports a name twice, which
// Node refuses to load. Nothing but src/index.ts imports this file, and only
// with `import()`.
import {
  UPDATE_GRACE_MS as UPDATE_GRACE_MSImpl,
  checkForUpdate as checkForUpdateImpl,
} from "./update-check.ts";

export const checkForUpdate = checkForUpdateImpl;
export const UPDATE_GRACE_MS = UPDATE_GRACE_MSImpl;
