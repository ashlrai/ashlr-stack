import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import { bunInstallArgv, defaultBunBin, supportedPlatform } from "./setup.mjs";

const root = resolve(import.meta.dir, "..");

function runSetup(entry: string) {
  return spawnSync(entry === "node" ? "node" : "bash", entry === "node" ? ["scripts/setup.mjs"] : ["scripts/setup.sh"], {
    cwd: root,
    encoding: "utf8",
    env: process.env,
  });
}

describe("scripts/setup.mjs", () => {
  test("accepts macOS, Windows, and Linux only", () => {
    expect(supportedPlatform("darwin")).toBe(true);
    expect(supportedPlatform("linux")).toBe(true);
    expect(supportedPlatform("win32")).toBe(true);
    expect(supportedPlatform("freebsd")).toBe(false);
  });

  test("installs Bun with the Windows PowerShell one-liner or the Unix curl script", () => {
    expect(bunInstallArgv("win32")).toEqual({
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "irm https://bun.sh/install.ps1 | iex",
      ],
    });
    expect(bunInstallArgv("linux").command).toBe("bash");
    expect(bunInstallArgv("darwin").args.join(" ")).toContain("curl -fsSL https://bun.sh/install | bash");
  });

  test("reuses an existing ~/.bun/bin binary before downloading Bun", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "stack-setup-bun-"));
    try {
      expect(defaultBunBin({ HOME: fakeHome }, "linux")).toBeNull();
      const bunBin = join(fakeHome, ".bun", "bin");
      mkdirSync(bunBin, { recursive: true });
      writeFileSync(join(bunBin, "bun"), "#!/bin/sh\n");
      expect(defaultBunBin({ HOME: fakeHome }, "linux")).toBe(bunBin);
      expect(defaultBunBin({ USERPROFILE: fakeHome }, "win32")).toBeNull();
      writeFileSync(join(bunBin, "bun.exe"), "");
      expect(defaultBunBin({ USERPROFILE: fakeHome }, "win32")).toBe(bunBin);
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  test("the workspace uses a single Bun lockfile compatible with deps on Bun 1.1.42", () => {
    expect(existsSync(join(root, "bun.lock"))).toBe(false);
    const lock = readFileSync(join(root, "bun.lockb"));
    const header = Buffer.from("#!/usr/bin/env bun\nbun-lockfile-format-v0\n");
    expect(lock.subarray(0, header.length)).toEqual(header);
    expect(
      lock.readUInt32LE(header.length),
      "Regenerate bun.lockb with Bun 1.1.42 from the last compatible lockfile.",
    ).toBe(2);
  });

  test("git treats bun.lockb as binary so line ending normalization cannot corrupt it", () => {
    const attrs = readFileSync(join(root, ".gitattributes"), "utf8");
    expect(attrs).toContain("bun.lockb -text");
  });

  test("shell entry and node entry are idempotent and smoke-test the catalog", () => {
    const lockPath = join(root, "bun.lockb");
    const originalLock = readFileSync(lockPath);
    for (const entry of ["node", "bash"] as const) {
      const result = runSetup(entry);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(readFileSync(lockPath).equals(originalLock)).toBe(true);
      expect(result.stdout).toContain(
        "setup: ready (stack providers --json, schema ashlr.stack.providers/v1).",
      );
    }
  }, 180_000);

  test("contributor shell scripts use LF, and the Windows bash shim template does too", () => {
    for (const path of ["scripts/setup.sh", "scripts/fast-check.sh", "scripts/setup.mjs"]) {
      expect(readFileSync(join(root, path), "utf8")).not.toContain("\r");
    }
    const installer = readFileSync(join(root, "scripts/install.ps1"), "utf8");
    expect(installer).toContain("#!/usr/bin/env bash`n");
    expect(installer).not.toContain("#!/usr/bin/env bash`r`n");
  });
});
