import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { commitSha, isInstallRelevant, isOsSensitive, runForeignOsLegs, runOsLegs, runWindowsInstall } from "./ci-os-scope.mjs";

test("docs-only diffs skip macOS and the Windows install smoke", () => {
  expect(runOsLegs("pull_request", ["README.md", "docs/guide.md"])).toBe(false);
  expect(runOsLegs("merge_group", [])).toBe(false);
  expect(runWindowsInstall("pull_request", ["README.md", "docs/guide.md"])).toBe(false);
  expect(runWindowsInstall("merge_group", ["README.md"])).toBe(false);
  expect(runWindowsInstall("push", ["README.md"])).toBe(false);
  expect(runWindowsInstall("push", ["packages/cli/src/index.ts"])).toBe(true);
  expect(runWindowsInstall("pull_request", ["packages/cli/src/index.ts"])).toBe(false);
  expect(runWindowsInstall("merge_group", ["packages/cli/src/index.ts"])).toBe(false);
  expect(runWindowsInstall("schedule", null)).toBe(true);
  expect(isInstallRelevant("packages/cli/src/index.ts")).toBe(true);
  expect(isInstallRelevant("packages/core/src/errors.ts")).toBe(true);
  expect(isInstallRelevant("bun.lock")).toBe(true);
  expect(isInstallRelevant("scripts/publish.sh")).toBe(true);
  expect(isInstallRelevant("scripts/ci-install-smoke.mjs")).toBe(true);
  expect(isInstallRelevant(".github/workflows/ci.yml")).toBe(true);
  expect(isInstallRelevant("packages/mcp/src/server.ts")).toBe(false);
  expect(isInstallRelevant("README.md")).toBe(false);
});

test("the path gate includes path handling, scripts, installers, manifests, lockfiles and the workflow", () => {
  const paths = [
    "packages/cli/src/lib/doctor-fix.ts",
    "packages/cli/src/lib/doctor-install.ts",
    "packages/cli/src/lib/fleet-gc.ts",
    "packages/cli/src/commands/open.ts",
    "packages/mcp/src/cwd.ts",
    "packages/mcp/src/stack-bin.ts",
    "packages/cli/src/commands/scan-path-spaces.test.ts",
    "scripts/install.sh",
    "scripts/install.ps1",
    "packages/site/public/install.sh",
    "package.json",
    "bun.lock",
    ".github/workflows/ci.yml",
    ".github/homebrew-formula.template.rb",
    ".gitattributes",
    "scripts/ci-os-scope.mjs",
    "scripts/ci-install-smoke.mjs",
  ];
  for (const path of paths) expect(isOsSensitive(path), path).toBe(true);
  expect(runOsLegs("pull_request", ["packages/core/src/errors.ts", ".github/workflows/ci.yml"])).toBe(true);
});

test("unrelated product code skips, and an unreadable diff or a schedule runs", () => {
  expect(isOsSensitive("packages/core/src/errors.ts")).toBe(false);
  expect(runOsLegs("pull_request", ["packages/core/src/errors.ts"])).toBe(false);
  expect(runOsLegs("pull_request", null)).toBe(true);
  expect(runOsLegs("schedule", [])).toBe(true);
  expect(runOsLegs("workflow_dispatch", [])).toBe(true);
});

test("only a 40-character commit SHA is accepted", () => {
  const sha = "a".repeat(40);
  expect(commitSha(sha)).toBe(sha);
  expect(commitSha(sha.toUpperCase())).toBe(sha.toUpperCase());
  expect(commitSha(`${sha}^{commit}`)).toBeUndefined();
  expect(commitSha("--output=/tmp/x")).toBeUndefined();
  expect(commitSha(`${sha};touch /tmp/x`)).toBeUndefined();
  expect(commitSha("")).toBeUndefined();
  const source = readFileSync(new URL("./ci-os-scope.mjs", import.meta.url), "utf8");
  expect(source).toContain('"--end-of-options"');
  expect(source).not.toContain("${base}...HEAD");
});

test("macOS and Windows legs never run on pull_request or merge_group", () => {
  for (const event of ["pull_request", "merge_group"]) {
    expect(runForeignOsLegs(event, [".github/workflows/ci.yml"])).toBe(false);
    expect(runForeignOsLegs(event, null)).toBe(false);
  }
  expect(runForeignOsLegs("schedule", null)).toBe(true);
  expect(runForeignOsLegs("workflow_dispatch", [])).toBe(true);
  expect(runForeignOsLegs("push", [".github/workflows/ci.yml"])).toBe(true);
  expect(runForeignOsLegs("push", ["README.md"])).toBe(false);
});
