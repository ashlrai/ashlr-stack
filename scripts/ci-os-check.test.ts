import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  compileTarget,
  commitInstallPath,
  parseLatestReleaseListing,
  parseSha256Line,
  releaseAsset,
  releaseListingPlan,
  sha256Bytes,
} from "./ci-install-smoke.mjs";
import { baseFor, firstTestFailure, firstTscDiagnostic, shouldRunTests } from "./ci-os-test.mjs";

test("compile targets and the documented install path come from the OS", () => {
  expect(compileTarget("linux", "x64")).toBe("bun-linux-x64");
  expect(compileTarget("darwin", "arm64")).toBe("bun-darwin-arm64");
  expect(compileTarget("win32", "x64")).toBe("bun-windows-x64");
  expect(compileTarget("linux", "mips")).toBe("");
  expect(commitInstallPath("linux", "/home/runner")).toBe("/home/runner/.ashlr/bin/stack");
  expect(commitInstallPath("darwin", "/Users/runner")).toBe("/Users/runner/.ashlr/bin/stack");
  expect(commitInstallPath("win32", "C:\\Users\\runner")).toBe("C:\\Users\\runner\\.local\\bin\\stack.exe");
  expect(releaseAsset("win32", "x64")).toBe("stack-windows-x64.exe");
  expect(releaseAsset("linux", "x64")).toBe("stack-linux-x64");
  expect(parseSha256Line("")).toBe("");
  expect(parseSha256Line("abc")).toBe("");
  const bytes = new TextEncoder().encode("stack");
  const sum = sha256Bytes(bytes);
  expect(parseSha256Line(`${sum}  stack-linux-x64`)).toBe(sum);
  expect(parseSha256Line(`${sum.toUpperCase()}  stack-linux-x64`)).toBe(sum);
});

test("the first failing test and the first typecheck error keep file and line", () => {
  const bun = [
    "fail.test.ts:",
    "3 |   expect(1).toBe(2);",
    "error: expect(received).toBe(expected)",
    "      at <anonymous> (/tmp/work/fail.test.ts:3:13)",
    "(fail) adds [0.40ms]",
  ].join("\n");
  expect(firstTestFailure(bun, "/tmp/work")).toEqual({ file: "fail.test.ts", line: "3", message: "adds" });
  const tsc = "packages/cli/src/index.ts:10:5 - error TS2322: Type 'string' is not assignable to type 'number'.";
  expect(firstTscDiagnostic(tsc)).toEqual({
    file: "packages/cli/src/index.ts",
    line: "10",
    message: "Type 'string' is not assignable to type 'number'.",
  });
});

function assetListing(names: string[]) {
  return parseLatestReleaseListing(0, JSON.stringify({ assets: names.map((name) => ({ name })) }));
}

function companionNames() {
  const names: string[] = [];
  for (const platform of ["linux", "darwin"]) {
    for (const arch of ["x64", "arm64"]) {
      const name = releaseAsset(platform, arch);
      names.push(name, `${name}.sha256`);
    }
  }
  return names;
}

test("release smoke skips only the Windows bootstrap when every other platform asset is published", () => {
  const asset = releaseAsset("win32", "x64");
  const plan = releaseListingPlan(assetListing(companionNames()), asset);
  expect(plan.action).toBe("skip");
  expect(plan.message).toContain("::notice::");
  expect(plan.message).toContain("predates this platform's asset");
  expect(plan.message).toContain(asset);
});

test("release smoke fails closed on an empty asset list", () => {
  expect(releaseListingPlan(assetListing([]), releaseAsset("win32", "x64")).action).toBe("fail");
  expect(releaseListingPlan(assetListing([]), releaseAsset("linux", "x64")).action).toBe("fail");
});

test("release smoke fails when the linux or mac asset itself is absent", () => {
  const names = companionNames().filter((name) => !name.startsWith("stack-linux-x64"));
  expect(releaseListingPlan(assetListing(names), releaseAsset("linux", "x64")).action).toBe("fail");
  const macNames = companionNames().filter((name) => !name.startsWith("stack-darwin-arm64"));
  expect(releaseListingPlan(assetListing(macNames), releaseAsset("darwin", "arm64")).action).toBe("fail");
});

test("release smoke fails the Windows bootstrap when one linux or darwin asset is missing", () => {
  const names = companionNames().filter((name) => name !== "stack-linux-arm64" && name !== "stack-linux-arm64.sha256");
  const plan = releaseListingPlan(assetListing(names), releaseAsset("win32", "x64"));
  expect(plan.action).toBe("fail");
  expect(plan.message).not.toContain("::notice::");
});

test("release smoke fails a case-mismatched Windows asset instead of skipping", () => {
  const names = [...companionNames(), "Stack-Windows-X64.exe"];
  const plan = releaseListingPlan(assetListing(names), releaseAsset("win32", "x64"));
  expect(plan.action).toBe("fail");
});

test("release smoke fails when the binary is published without its checksum", () => {
  const asset = "stack-windows-x64.exe";
  const listing = parseLatestReleaseListing(
    0,
    JSON.stringify({
      assets: [{ name: asset }, { name: "stack-linux-x64" }, { name: "stack-linux-x64.sha256" }],
    }),
  );
  const plan = releaseListingPlan(listing, asset);
  expect(plan.action).toBe("fail");
  expect(plan.message).toContain("::error::");
  expect(plan.message).toContain("checksum is missing");
});

test("release smoke fails when the latest release asset list cannot be read", () => {
  const asset = "stack-windows-x64.exe";
  for (const listing of [
    parseLatestReleaseListing(22, ""),
    parseLatestReleaseListing(0, "not-json"),
    parseLatestReleaseListing(0, JSON.stringify({ assets: null })),
    parseLatestReleaseListing(0, JSON.stringify({ assets: [{ name: "" }] })),
  ]) {
    const plan = releaseListingPlan(listing, asset);
    expect(plan.action).toBe("fail");
    expect(plan.message).toContain("::error::");
    expect(plan.message).not.toContain("::notice::");
  }
});

test("release smoke keeps verifying when the checksum is published", () => {
  const asset = "stack-windows-x64.exe";
  const both = parseLatestReleaseListing(
    0,
    JSON.stringify({ assets: [{ name: asset }, { name: `${asset}.sha256` }] }),
  );
  const checksumOnly = parseLatestReleaseListing(
    0,
    JSON.stringify({ assets: [{ name: `${asset}.sha256` }] }),
  );
  expect(releaseListingPlan(both, asset).action).toBe("verify");
  expect(releaseListingPlan(checksumOnly, asset).action).toBe("verify");
});

// The stub is a curl executable. Windows resolves curl.exe, so this process check runs on Unix.
test.skipIf(process.platform === "win32")("a release smoke refusal exits nonzero", () => {
  const dir = mkdtempSync(join(tmpdir(), "stack-smoke-curl-"));
  const stub = join(dir, "curl-stub.js");
  writeFileSync(
    stub,
    `const fs = require("node:fs");
const args = process.argv.slice(2);
const index = args.indexOf("--output");
if (index < 0 || !args[index + 1]) process.exit(2);
fs.writeFileSync(args[index + 1], '{"assets":[]}');
`,
  );
  const curl = join(dir, "curl");
  writeFileSync(curl, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(stub)} "$@"\n`);
  chmodSync(curl, 0o755);
  try {
    const result = spawnSync(process.execPath, [join(import.meta.dir, "ci-install-smoke.mjs"), "release"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` },
    });
    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain("::error::");
    expect(`${result.stdout}${result.stderr}`).not.toContain("::notice::");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main, schedule, and release PRs run the whole suite; the queue stays affected-only", () => {
  const sha = "a".repeat(40);
  expect(baseFor("schedule", "")).toEqual({ all: true });
  expect(baseFor("workflow_dispatch", undefined)).toEqual({ all: true });
  expect(baseFor("push", sha, "", true)).toEqual({ all: true });
  expect(baseFor("push", sha)).toEqual({ base: sha });
  expect(baseFor("pull_request", sha, "release-please--branches--main", true)).toEqual({ all: true });
  expect(baseFor("pull_request", sha, "release-please--branches--main")).toEqual({ base: sha });
  expect(baseFor("merge_group", sha)).toEqual({ base: sha });
  expect(baseFor("pull_request", sha, "cursor/fast-windows-ci-2dce", true)).toEqual({ base: sha });
  expect(baseFor("pull_request", "")).toEqual({ error: "affected tests need a 40-character base SHA" });
  expect(baseFor("merge_group", "HEAD~1")).toEqual({ error: "affected tests need a 40-character base SHA" });
  expect(shouldRunTests("pull_request", "[]")).toBe(false);
  expect(shouldRunTests("merge_group", "[]")).toBe(false);
  expect(shouldRunTests("merge_group", '["./packages/core"]')).toBe(true);
  expect(shouldRunTests("push", "[]")).toBe(true);
});
