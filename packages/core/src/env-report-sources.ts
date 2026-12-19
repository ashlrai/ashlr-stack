/**
 * What `buildEnvJson` in reports.ts loads on demand, behind one module of its
 * own. phantom.ts and config.ts are also imported statically elsewhere
 * (pipeline.ts, registry.ts), so an `await import()` of either made one module
 * both a split entry point and part of a shared chunk in the MCP server's
 * bundle; Bun 1.2.0, the oldest supported Bun, built that into a chunk that
 * exports the same name twice, which Node refuses to load. Only reports.ts
 * imports this file, and only lazily.
 */
import { readConfig } from "./config.ts";
import { __resetPhantomCache, isPhantomInstalled, listSecrets } from "./phantom.ts";

export const envReportSources = {
  __resetPhantomCache,
  isPhantomInstalled,
  listSecrets,
  readConfig,
};
