import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  compileTarget,
  commitInstallPath,
  parseSha256Line,
  releaseAsset,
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
fs.writeFileSync(args[index + 1], "not-a-checksum");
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
