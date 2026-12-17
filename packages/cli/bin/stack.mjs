#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import module from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { binaryTarget, selectLaunch } from "./binary-target.mjs";

// Persist V8's compiled bytecode for dist/index.js (Node ≥22.1; no-ops on
// older runtimes). Re-parsing the bundle is the largest slice of cold start.
try {
  module.enableCompileCache?.();
} catch {
  // An optimization only — never let a cache failure block launch.
}

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const target = binaryTarget(process.platform, process.arch);
const nativePath = target ? join(root, "binaries", target.file) : "";
const jsPath = join(root, "dist", "index.js");
const decided = selectLaunch({
  platform: process.platform,
  arch: process.arch,
  nativeExists: nativePath !== "" && existsSync(nativePath),
  jsExists: existsSync(jsPath),
});

if (decided.kind === "error") {
  process.stderr.write(`stack: ${decided.message}\n`);
  process.exit(1);
}

if (decided.kind === "javascript") {
  // Run the bundle in this process. Spawning `node dist/index.js` booted a
  // second Node runtime on every call (npx and each MCP tool call), roughly
  // doubling startup. The bundle reads its arguments from process.argv.slice(2),
  // which is the same argv here, and sets process.exitCode or exits itself.
  await import(pathToFileURL(jsPath).href);
} else {
  const child = spawn(nativePath, process.argv.slice(2), {
    stdio: "inherit",
    windowsHide: true,
    shell: false,
  });
  child.on("error", (err) => {
    process.stderr.write(`stack: could not start ${nativePath}: ${err.message}\n`);
    process.exit(1);
  });
  child.on("exit", (code) => process.exit(code ?? 1));
}
