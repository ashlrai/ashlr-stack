import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";

// Path gate for the Windows and macOS legs. Docs-only and other unrelated
// diffs skip those runners. The categories below are the ones that can behave
// differently per OS: path handling, shell scripts, installers, manifests,
// lockfiles, and this workflow (including the scripts it runs).

const PATH_MODULES = new Set([
  "packages/cli/src/commands/open.ts",
  "packages/cli/src/lib/doctor-fix.ts",
  "packages/cli/src/lib/doctor-install.ts",
  "packages/cli/src/lib/fleet-gc.ts",
  "packages/mcp/src/cwd.ts",
  "packages/mcp/src/stack-bin.ts",
]);

/** Allow only a full commit SHA, so the value cannot be a git option or a revision expression. */
export function commitSha(value) {
  return /^([0-9a-f]{40})$/i.exec(value ?? "")?.[1];
}

export function isOsSensitive(path) {
  const name = path.split("/").at(-1) ?? "";
  if (/\.(?:sh|ps1|cmd|bat)$/i.test(name)) return true;
  if (name === "package.json" || name === "bun.lock" || name === "bun.lockb" || name === "package-lock.json") {
    return true;
  }
  if (path.startsWith(".github/workflows/")) return true;
  if (path === ".github/homebrew-formula.template.rb" || path === ".gitattributes") return true;
  if (path.startsWith("scripts/ci-os") || path.startsWith("scripts/ci-install-smoke")) return true;
  if (PATH_MODULES.has(path)) return true;
  return /(?:^|\/)[^/]*path[^/]*\.(?:ts|tsx|mjs|js)$/i.test(path);
}

export function runOsLegs(event, paths) {
  if (event === "schedule" || event === "workflow_dispatch") return true;
  if (paths == null) return true;
  return paths.some(isOsSensitive);
}

/**
 * Windows and macOS legs never run on pull_request or merge_group: a queued
 * macOS or Windows runner holds the merge queue. Other events follow the path gate.
 */
export function runForeignOsLegs(event, paths) {
  if (event === "pull_request" || event === "merge_group") return false;
  return runOsLegs(event, paths);
}

/** Paths that can change the compiled `stack` binary the install smoke runs. */
export function isInstallRelevant(path) {
  if (path.startsWith("packages/cli/") || path.startsWith("packages/core/")) return true;
  if (path === "package.json" || path === "bun.lock" || path === "bun.lockb") return true;
  if (path.startsWith("scripts/ci-install-smoke")) return true;
  if (path === "scripts/publish.sh") return true;
  if (path === "scripts/setup.sh" || path === "scripts/setup.ps1" || path === "scripts/setup.mjs") return true;
  if (path === "packages/mcp/package.json" || path === "packages/mcp/server.json") return true;
  if (path === ".github/workflows/ci.yml" || path === ".github/workflows/release.yml") return true;
  return /(^|\/)install\.(?:sh|ps1)$/i.test(path);
}

/**
 * Install smoke runs when the diff can change install or packaging, never on
 * pull_request or merge_group. Schedule and manual runs have no diff.
 */
export function runWindowsInstall(event, paths) {
  if (event === "pull_request" || event === "merge_group") return false;
  if (event === "schedule" || event === "workflow_dispatch") return true;
  if (paths == null) return true;
  return paths.some(isInstallRelevant);
}

function gitText(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) return undefined;
  return result.stdout.trim();
}

function changedPaths(base) {
  const requested = commitSha(base);
  if (!requested) return null;
  const verified = commitSha(gitText(["rev-parse", "--verify", "--end-of-options", requested]));
  if (!verified) return null;
  const mergeBase = commitSha(gitText(["merge-base", "--end-of-options", verified, "HEAD"]));
  if (!mergeBase) return null;
  const diff = spawnSync(
    "git",
    ["diff", "--name-only", "-z", "--end-of-options", mergeBase, "HEAD", "--"],
    { encoding: "utf8" },
  );
  if (diff.status !== 0) return null;
  return diff.stdout.split("\0").filter(Boolean);
}

function main() {
  const event = process.env.EVENT_NAME ?? "";
  const scheduled = event === "schedule" || event === "workflow_dispatch";
  const paths = scheduled ? null : changedPaths(process.env.BASE_SHA ?? "");
  const value = runOsLegs(event, paths) ? "true" : "false";
  const install = runWindowsInstall(event, paths) ? "true" : "false";
  const foreign = runForeignOsLegs(event, paths) ? "true" : "false";
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `run_os=${value}\nrun_windows_install=${install}\nrun_foreign_os=${foreign}\n`);
  }
  console.log(`run_os=${value}`);
  console.log(`run_windows_install=${install}`);
  console.log(`run_foreign_os=${foreign}`);
}

if (process.argv[1]?.endsWith("ci-os-scope.mjs")) main();
