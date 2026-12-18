import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_ENTRY } from "./_cli.ts";

/**
 * `stack worktree-disk` ranks the repo's registered worktrees by allocated
 * bytes so a user can see which checkouts to prune. lib/worktree-disk.test.ts
 * pins the collector; this pins the command's own contract: the human table
 * (state words, the `+` lower-bound mark, the footer note) and the
 * schemaVersion 1 JSON, plus how --repo/--base and the cwd default resolve.
 */

function git(path: string, ...args: string[]) {
  const r = spawnSync("git", ["-C", path, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
}

function worktreeDisk(args: string[], cwd: string) {
  const r = spawnSync(process.execPath, [CLI_ENTRY, "worktree-disk", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      NO_COLOR: "1",
      CI: "1",
      STACK_NO_UPDATE_CHECK: "1",
    },
    timeout: 30_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function samePath(left: string, right: string): boolean {
  try {
    return realpathSync(left).toLowerCase() === realpathSync(right).toLowerCase();
  } catch {
    return left.replaceAll("\\", "/").toLowerCase() === right.replaceAll("\\", "/").toLowerCase();
  }
}

async function buildRepo(): Promise<{ dir: string; repo: string; other: string; missing: string }> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "worktree-disk-cmd-")));
  const repo = join(dir, "repo");
  const other = join(dir, "other");
  const missing = join(dir, "missing");
  await mkdir(repo);
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "user.name", "Test");
  await writeFile(join(repo, "tracked"), "initial");
  git(repo, "add", "tracked");
  git(repo, "commit", "-m", "initial");
  git(repo, "worktree", "add", "-b", "feature", other);
  await writeFile(join(other, "tracked"), "feature");
  git(other, "commit", "-am", "feature");
  await writeFile(join(other, "untracked"), Buffer.alloc(128 * 1024, 1));
  git(repo, "worktree", "add", "-b", "gone", missing);
  await rm(missing, { recursive: true });
  return { dir, repo, other, missing };
}

describe("stack worktree-disk", () => {
  test("bare run in a repo prints the header and one state line per worktree", async () => {
    const { dir, repo, other, missing } = await buildRepo();
    try {
      const r = worktreeDisk([], repo);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Worktree disk usage");
      // No remote in this repo, so the merge target falls back to `main`.
      expect(r.stdout).toContain("merge target: main");
      const lines = r.stdout.split("\n").filter((l) => /^\d+\+? bytes/.test(l.trim()));
      expect(lines.length).toBe(3);
      // Format: `<bytes>[+] bytes  <merged|unmerged|unknown>  <dirty|clean|unknown>  <path>`
      for (const line of lines) {
        expect(line).toMatch(
          /^\d+\+? bytes {2}(merged|unmerged|unknown) {2}(dirty|clean|unknown) {2}\S/,
        );
      }
      // The feature worktree committed ahead of main and has an untracked file.
      const feature = lines.find((l) => samePath(l.trim().split(/ {2}/).pop() ?? "", other));
      expect(feature).toBeDefined();
      expect(feature).toContain("unmerged");
      expect(feature).toContain("dirty");
      // The missing worktree: unreadable size is a lower bound, dirt unknown.
      const gone = lines.find((l) => samePath(l.trim().split(/ {2}/).pop() ?? "", missing));
      expect(gone).toBeDefined();
      expect(gone).toContain("+ bytes");
      expect(gone).toContain("unknown");
      expect(r.stdout).toContain("+ means the size is a lower bound");
      // Largest first.
      const sizes = lines.map((l) => Number.parseInt(l, 10));
      expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("--json emits schemaVersion 1 with ranked entries and resolved paths", async () => {
    const { dir, repo, other, missing } = await buildRepo();
    try {
      const r = worktreeDisk(["--repo", repo, "--base", "main", "--json"], dir);
      expect(r.code).toBe(0);
      const report = JSON.parse(r.stdout);
      expect(report.schemaVersion).toBe(1);
      expect(report.base).toBe("main");
      expect(report.baseResolved).toBe(true);
      expect(samePath(report.repo, repo)).toBe(true);
      expect(report.entries.length).toBe(3);
      expect(report.entries.map((e: { bytes: number }) => e.bytes)).toEqual(
        report.entries.map((e: { bytes: number }) => e.bytes).sort((a: number, b: number) => b - a),
      );
      const feature = report.entries.find((e: { path: string }) => samePath(e.path, other));
      expect(feature).toMatchObject({
        branch: "feature",
        merged: false,
        dirty: true,
        complete: true,
      });
      const gone = report.entries.find((e: { path: string }) => samePath(e.path, missing));
      expect(gone).toMatchObject({ bytes: 0, complete: false, dirty: null });
      for (const e of report.entries) {
        expect(Object.keys(e).sort()).toEqual(
          ["branch", "bytes", "complete", "dirty", "head", "merged", "path"].sort(),
        );
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("--base names the merge target; an unresolvable one reports baseResolved false", async () => {
    const { dir, repo } = await buildRepo();
    try {
      const r = worktreeDisk(["--repo", repo, "--base", "no-such-ref", "--json"], repo);
      expect(r.code).toBe(0);
      const report = JSON.parse(r.stdout);
      expect(report.base).toBe("no-such-ref");
      expect(report.baseResolved).toBe(false);
      expect(report.entries.every((e: { merged: boolean | null }) => e.merged === null)).toBe(true);
      const human = worktreeDisk(["--repo", repo, "--base", "no-such-ref"], repo);
      expect(human.code).toBe(0);
      expect(human.stdout).toContain("merge target: no-such-ref");
      expect(human.stdout).toContain("unknown");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
