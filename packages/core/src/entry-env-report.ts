// Lazy-import entry point for what `buildEnvJson` in reports.ts loads on
// demand. config.ts and phantom.ts are each also imported statically by
// registry.ts and pipeline.ts, so an `import()` of it made it both a split
// entry point and part of a shared chunk; Bun 1.2.0, the oldest supported Bun,
// bundles that into a chunk that exports a name twice, which Node refuses to
// load. Nothing but reports.ts imports this file, and only with `import()`.
import { getService as getServiceImpl, readConfig as readConfigImpl } from "./config.ts";
import {
  __resetPhantomCache as __resetPhantomCacheImpl,
  isPhantomInstalled as isPhantomInstalledImpl,
  listSecrets as listSecretsImpl,
} from "./phantom.ts";

export const __resetPhantomCache = __resetPhantomCacheImpl;
export const isPhantomInstalled = isPhantomInstalledImpl;
export const listSecrets = listSecretsImpl;
export const readConfig = readConfigImpl;
export const getService = getServiceImpl;
