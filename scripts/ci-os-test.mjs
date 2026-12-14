import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { commitSha } from "./ci-os-scope.mjs";

export function firstTscDiagnostic(text) {
  const match = text.match(/^(.+?):(\d+):\d+ - error TS\d+: (.+)$/m);
  if (!match) return null;
  return { file: match[1], line: match[2], message: match[3] };
}

export function firstTestFailure(text, cwd = "") {
  const at = text.match(/\(([^()\n]+):(\d+):\d+\)/);
  const name = text.match(/^\(fail\) (.+?) \[/m);
  if (!at) return null;
  let file = at[1];
  if (cwd && file.startsWith(cwd)) file = file.slice(cwd.length).replace(/^[/\\]/, "");
  return { file: file.replaceAll("\\", "/"), line: at[2], message: name?.[1] ?? "test failed" };
}

function annotate(failure) {
  const message = failure.message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  console.error(`::error file=${failure.file},line=${failure.line}::${message}`);
}

function run(command, args) {
  return spawnSync(command, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

function failClosed(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

const FULL_SUITE = new Set(["schedule", "workflow_dispatch"]);

/** release-please opens version PRs on branches named release-please--... */
export function isReleaseBranch(ref) {
  return (ref ?? "").startsWith("release-please");
}

/**
 * Schedule and manual runs test everything on every OS. The Windows job also
 * does that on a push to main and on a release-please pull request. A normal
 * pull request and the merge queue run the affected set and must supply a
 * full commit SHA.
 */
export function baseFor(event, baseSha, headRef = "", windowsFull = false) {
  if (FULL_SUITE.has(event)) return { all: true };
  if (windowsFull && event === "push") return { all: true };
  if (windowsFull && event === "pull_request" && isReleaseBranch(headRef)) return { all: true };
  const base = commitSha(baseSha);
  return base ? { base } : { error: "affected tests need a 40-character base SHA" };
}

/** An empty affected set on a pull request or in the merge queue skips install and test. */
export function shouldRunTests(event, listed) {
  if (event === "pull_request" || event === "merge_group") return listed !== "[]";
  return true;
}

function listedTests(scope) {
  if (scope.all) return "ALL";
  const selected = run("bun", ["scripts/affected-tests.ts", scope.base]);
  if (selected.status !== 0) {
    const detail = `${selected.stdout ?? ""}${selected.stderr ?? ""}`.trim();
    failClosed(detail || "could not list affected tests");
  }
  return selected.stdout.trim();
}

function main() {
  const event = process.env.EVENT_NAME ?? "";
  const scope = baseFor(
    event,
    process.env.BASE_SHA,
    process.env.HEAD_REF ?? "",
    process.env.CI_WINDOWS_FULL === "1",
  );
  if (scope.error) failClosed(scope.error);
  const listed = listedTests(scope);
  const runTests = shouldRunTests(event, listed);
  if (process.argv.includes("--plan")) {
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `test=${runTests ? "true" : "false"}\n`);
    console.log(runTests ? `windows tests: ${listed}` : "windows tests: none");
    return;
  }
  if (!runTests) {
    console.log("no affected tests");
    return;
  }
  const typecheck = run("bun", ["x", "tsc", "--noEmit", "-p", "tsconfig.json"]);
  if (typecheck.status !== 0) {
    const text = `${typecheck.stdout ?? ""}\n${typecheck.stderr ?? ""}`;
    const diagnostic = firstTscDiagnostic(text);
    if (diagnostic) annotate(diagnostic);
    else console.error("::error::typecheck failed");
    const frame = text.split("\n").filter((line) => line.trim()).slice(0, 12);
    console.error(frame.join("\n"));
    process.exit(typecheck.status ?? 1);
  }
  const targets = listed === "ALL" ? [] : JSON.parse(listed);
  const full = scope.all || listed === "ALL";
  const tested = run("bun", ["test", ...(full ? [] : ["--bail=1"]), "--only-failures", ...targets]);
  if (tested.status !== 0) {
    const text = `${tested.stdout ?? ""}\n${tested.stderr ?? ""}`;
    const failure = firstTestFailure(text, process.cwd());
    if (failure) annotate(failure);
    else console.error("::error::test failed");
    console.error(text.trim());
    process.exit(tested.status ?? 1);
  }
  console.log(listed === "ALL" ? "affected tests: ALL" : `affected tests: ${listed}`);
}

if (process.argv[1]?.endsWith("ci-os-test.mjs")) main();
