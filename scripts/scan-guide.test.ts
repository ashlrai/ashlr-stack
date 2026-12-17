// Keeps docs/scan-guide.md honest: every JSON example and every quoted error
// message in the guide is reproduced by running the real `stack scan`.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(70_000);

const roots: string[] = [];
const cli = join(import.meta.dir, "../packages/cli/src/index.ts");
const guide = readFileSync(join(import.meta.dir, "../docs/scan-guide.md"), "utf8");
const jsonBlocks = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => m[1]);
const errorBlocks = [...guide.split("\n## Errors\n")[1].matchAll(/```text\n([\s\S]*?)\n```/g)].map(
  (m) => m[1],
);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "scan-guide-"));
  roots.push(root);
  return root;
}

function scan(cwd: string, ...args: string[]) {
  return spawnSync("bun", [cli, "scan", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", CI: "1" },
    timeout: 30_000,
  });
}

function scanJson(cwd: string, ...args: string[]) {
  const result = scan(cwd, "--json", ...args);
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout);
}

/** A --json error: exit 1, empty stdout, and stderr ending in the documented message. */
function expectJsonError(cwd: string, args: string[], message: string) {
  const result = scan(cwd, "--json", ...args);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  // Bun echoes its own parse error for a malformed cwd package.json first.
  expect(result.stderr.trim().endsWith(message)).toBe(true);
}

test("the guide documents three JSON examples and six error messages", () => {
  expect(jsonBlocks).toHaveLength(3);
  expect(errorBlocks).toHaveLength(6);
});

test("documented empty and populated JSON match the scan command", () => {
  const empty = project();
  writeFileSync(join(empty, "package.json"), "{}");
  expect(scanJson(empty)).toEqual(JSON.parse(jsonBlocks[0]));

  const populated = project();
  writeFileSync(join(populated, "package.json"), jsonBlocks[1]);
  writeFileSync(join(populated, "vercel.json"), "");
  expect(scanJson(populated)).toEqual(JSON.parse(jsonBlocks[2]));
  expect(existsSync(join(populated, ".stack.toml"))).toBe(false);
});

test("invalid confidence is reported before a missing path and accepts a corrected value", () => {
  const cwd = project();
  expectJsonError(cwd, ["--path", "./apps/api", "--confidence", "hgih"], errorBlocks[0]);
  expect(scanJson(cwd, "--confidence", "HIGH")).toEqual({ hits: [] });
});

test("a missing path fails without creating it and succeeds after correction", () => {
  const cwd = project();
  expectJsonError(cwd, ["--path", "./apps/api"], errorBlocks[1]);
  expect(existsSync(join(cwd, "apps"))).toBe(false);
  expect(scanJson(cwd, "--path", ".")).toEqual({ hits: [] });
});

test("a file path names the directory to pass instead", () => {
  const cwd = project();
  mkdirSync(join(cwd, "apps/api"), { recursive: true });
  writeFileSync(join(cwd, "apps/api/package.json"), "{}");
  expectJsonError(cwd, ["--path", "./apps/api/package.json"], errorBlocks[2]);
  expect(scanJson(cwd, "--path", "./apps/api")).toEqual({ hits: [] });
});

test("a malformed manifest prevents partial results until its JSON is fixed", () => {
  const cwd = project();
  writeFileSync(join(cwd, "package.json"), '{"dependencies": {');
  writeFileSync(join(cwd, "fly.toml"), "");
  expectJsonError(cwd, ["--path", "."], errorBlocks[3]);
  expect(existsSync(join(cwd, ".stack.toml"))).toBe(false);
  writeFileSync(join(cwd, "package.json"), "{}");
  const hits = scanJson(cwd, "--path", ".").hits.map((hit: { provider: string }) => hit.provider);
  expect(hits).toContain("fly");
});

test("an unreadable manifest path reports an error rather than an empty scan", () => {
  const cwd = project();
  mkdirSync(join(cwd, "package.json"));
  expectJsonError(cwd, ["--path", "."], errorBlocks[4]);
});

test("--auto without a terminal exits 1 with the documented message", () => {
  const cwd = project();
  writeFileSync(join(cwd, "fly.toml"), "");
  const result = scan(cwd, "--auto");
  expect(result.status).toBe(1);
  expect(`${result.stdout}${result.stderr}`).toContain(errorBlocks[5]);
  expect(existsSync(join(cwd, ".stack.toml"))).toBe(false);
});
