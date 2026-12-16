#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import nodeModule from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { binaryTarget, selectLaunch } from "./binary-target.mjs";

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
  // The single-file bundle inlines every command and provider, so parsing it
  // is most of cold start. Keep V8's compile cache on disk so later runs skip
  // recompiling (Node >=22.1 exposes this; older runtimes skip it), and never
  // let a cache-dir problem break startup.
  try {
    nodeModule.enableCompileCache?.();
  } catch {
    // best-effort only
  }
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
