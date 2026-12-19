// Lazy-import entry point for `stack scan --auto`'s provisioning.
// lib/phantom-preflight.ts and @ashlr/stack-core/pipeline are also imported
// statically by other commands (add, apply, env, remove), so an `import()` of
// them made each both a split entry point and part of a shared chunk; Bun
// 1.2.0, the oldest supported Bun, bundles that into a chunk that exports a
// name twice, which Node refuses to load. Nothing but commands/scan.ts imports
// this file, and only with `import()`.
import { addService as addServiceImpl } from "@ashlr/stack-core/pipeline";
import { requirePhantom as requirePhantomImpl } from "./phantom-preflight.ts";

export const addService = addServiceImpl;
export const requirePhantom = requirePhantomImpl;
