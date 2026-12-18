import { expect, test } from "bun:test";
import { parseWorktreePorcelain } from "./git-worktree.ts";

test("parseWorktreePorcelain parses -z records", () => {
  const text =
    "worktree /a/b\0HEAD abc123\0branch refs/heads/x\0\0" +
    "worktree /c/d\0HEAD def456\0detached\0locked reason\0prunable why\0\0";
  const wts = parseWorktreePorcelain(text);
  expect(wts).toHaveLength(2);
  expect(wts[0]).toMatchObject({ path: "/a/b", head: "abc123", branch: "refs/heads/x" });
  expect(wts[1]).toMatchObject({ path: "/c/d", detached: true, locked: true, prunable: true });
});

test("parseWorktreePorcelain parses newline records (no -z)", () => {
  const text = [
    "worktree /repo/main",
    "HEAD abc123",
    "branch refs/heads/main",
    "",
    "worktree /repo/wt1",
    "HEAD def456",
    "detached",
    "",
    "worktree /repo/wt2",
    "HEAD 789abc",
    "branch refs/heads/feature",
    "prunable gitdir file points to non-existent location",
    "",
  ].join("\n");
  const wts = parseWorktreePorcelain(text);
  expect(wts).toHaveLength(3);
  expect(wts[0]).toMatchObject({ path: "/repo/main", head: "abc123", branch: "refs/heads/main" });
  expect(wts[1]).toMatchObject({ path: "/repo/wt1", detached: true, branch: null });
  expect(wts[2]).toMatchObject({ path: "/repo/wt2", prunable: true });
  expect(wts.filter((w) => w.detached)).toHaveLength(1);
  expect(wts.filter((w) => w.prunable)).toHaveLength(1);
  expect(parseWorktreePorcelain("")).toHaveLength(0);
});
