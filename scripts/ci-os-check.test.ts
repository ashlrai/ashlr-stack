import { expect, test } from "bun:test";
import {
  compileTarget,
  commitInstallPath,
  parseLatestReleaseListing,
  parseSha256Line,
  releaseAsset,
  releaseListingPlan,
  sha256Bytes,
} from "./ci-install-smoke.mjs";
import { baseFor, firstTestFailure, firstTscDiagnostic } from "./ci-os-test.mjs";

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

test("release smoke skips when the latest release has neither the binary nor its checksum", () => {
  const asset = "stack-windows-x64.exe";
  const listing = parseLatestReleaseListing(
    0,
    JSON.stringify({
      assets: [{ name: "stack-linux-x64" }, { name: "stack-linux-x64.sha256" }],
    }),
  );
  const plan = releaseListingPlan(listing, asset);
  expect(plan.action).toBe("skip");
  expect(plan.message).toContain("::notice::");
  expect(plan.message).toContain("predates this platform's asset");
  expect(plan.message).toContain(asset);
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

test("scheduled and manual runs test everything, other events need a full base SHA", () => {
  const sha = "a".repeat(40);
  expect(baseFor("schedule", "")).toEqual({ all: true });
  expect(baseFor("workflow_dispatch", undefined)).toEqual({ all: true });
  expect(baseFor("push", sha)).toEqual({ base: sha });
  expect(baseFor("pull_request", "")).toEqual({ error: "affected tests need a 40-character base SHA" });
  expect(baseFor("push", "HEAD~1")).toEqual({ error: "affected tests need a 40-character base SHA" });
});
