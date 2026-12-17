import { afterAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The published `stack` bin (bin/stack.mjs) falls back to dist/index.js when
// no native binary ships for the platform, which is every npm install today.
// It must run the bundle in its own process: spawning a second `node` doubled
// startup for npx and for every MCP tool call.

const BIN_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin");
const root = mkdtempSync(join(tmpdir(), "stack-launcher-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

mkdirSync(join(root, "bin"));
mkdirSync(join(root, "dist"));
for (const f of ["stack.mjs", "binary-target.mjs"]) {
  copyFileSync(join(BIN_DIR, f), join(root, "bin", f));
}
// Stand-in bundle: reports what it saw and sets an exit code like the CLI does.
writeFileSync(
  join(root, "dist", "index.js"),
  `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ args: process.argv.slice(2), entry: process.argv[1], pid: process.pid }));
process.exitCode = 3;
`,
);

async function launch(args: string[]) {
  // Use Bun.spawn instead of spawnSync because Bun 1.2.0's spawnSync omits r.pid.
  const proc = Bun.spawn(["node", join(root, "bin", "stack.mjs"), ...args], {
    env: { PATH: process.env.PATH ?? "" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { pid: proc.pid, status, stdout, stderr };
}

test("the JS fallback runs the bundle in the launcher process", async () => {
  const r = await launch(["providers", "--json", "--", "x y"]);
  expect(r.stderr).toBe("");
  const seen = JSON.parse(r.stdout);
  // argv[1] stays the launcher, so no second node process was started.
  expect(seen.entry).toBe(join(root, "bin", "stack.mjs"));
  expect(seen.pid).toBe(r.pid);
  expect(seen.args).toEqual(["providers", "--json", "--", "x y"]);
});

test("the bundle's exit code is the launcher's exit code", async () => {
  expect((await launch(["--version"])).status).toBe(3);
});
