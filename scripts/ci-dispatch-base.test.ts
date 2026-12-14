import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASE_BRANCH, QUEUE_REF, dispatchBaseBranch, resolveDispatchScanBase } from "./ci-dispatch-base.mjs";

const ROOT = join(import.meta.dir, "..");
const SCRUB = join(ROOT, ".github/tests/secret-shape/scrub.pl");
const SCRIPT = join(import.meta.dir, "ci-dispatch-base.mjs");
const sha = (char: string) => char.repeat(40);
const QUEUE = "refs/heads/gh-readonly-queue/main/pr-9-" + sha("a");
const T = 30000;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

// The leak is built at run time so no token-shaped literal sits in this file.
const LEAK = "ghp_" + "abc".repeat(12);

// origin: the base branch has A. revert/x has A, B (adds a leak), C (clean). The
// clone is shallow and holds only revert/x, like an Actions checkout.
function fixture(opts: { base?: string; unrelated?: boolean } = {}) {
  const base = opts.base ?? "main";
  const dir = mkdtempSync(join(tmpdir(), "dispatch-base-"));
  const origin = join(dir, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", base);
  writeFileSync(join(origin, "README.md"), "a\n");
  git(origin, "add", ".");
  git(origin, "commit", "-q", "-m", "A");
  const baseSha = git(origin, "rev-parse", "HEAD").trim();
  git(origin, "checkout", "-q", ...(opts.unrelated ? ["--orphan", "revert/x"] : ["-b", "revert/x"]));
  if (opts.unrelated) git(origin, "rm", "-rqf", ".");
  mkdirSync(join(origin, "src"), { recursive: true });
  writeFileSync(join(origin, "src/leak.ts"), 'export const key = "' + LEAK + '";\n');
  git(origin, "add", ".");
  git(origin, "commit", "-q", "-m", "B adds a leak");
  writeFileSync(join(origin, "src/ok.ts"), "export const ok = 1;\n");
  git(origin, "add", ".");
  git(origin, "commit", "-q", "-m", "C is clean");
  const work = join(dir, "work");
  git(dir, "clone", "-q", "--depth", "1", "--branch", "revert/x", "file://" + origin, work);
  return { dir, work, baseSha, head: git(work, "rev-parse", "HEAD").trim() };
}

function scan(cwd: string, from: string, to: string): number | null {
  const diff = git(cwd, "diff", "--no-color", "--no-ext-diff", from, to);
  return spawnSync("perl", [SCRUB, "--check", "--allow-fixtures"], { input: diff, encoding: "utf8" }).status;
}

describe("dispatch scan base", () => {
  test("only the exact merge queue ref of main is accepted", () => {
    expect(BASE_BRANCH).toBe("main");
    expect(QUEUE_REF.test(QUEUE)).toBe(true);
    for (const bad of [
      "refs/heads/gh-readonly-queue/x",
      "refs/heads/gh-readonly-queue/main/pr-9-zzz",
      "refs/heads/gh-readonly-queue/main/pr-0-" + sha("a"),
      "refs/heads/gh-readonly-queue/master/pr-9-" + sha("a"),
      "refs/heads/gh-readonly-queue/main/pr-9-" + sha("a") + "x",
      "refs/heads/gh-readonly-queue/main/pr-9-" + sha("a") + "/y",
      "gh-readonly-queue/main/pr-9-" + sha("a"),
    ]) {
      expect(QUEUE_REF.test(bad), bad).toBe(false);
      if (bad.startsWith("refs/heads/gh-readonly-queue/")) {
        expect(() => dispatchBaseBranch({ event: "workflow_dispatch", ref: bad }), bad).toThrow(/merge queue ref/);
      }
    }
    expect(dispatchBaseBranch({ event: "workflow_dispatch", ref: QUEUE })).toBe("main");
    expect(dispatchBaseBranch({ event: "workflow_dispatch", ref: "refs/heads/revert/" + sha("b") })).toBe("main");
    expect(() => dispatchBaseBranch({ event: "workflow_dispatch", ref: "refs/heads/revert/../x" })).toThrow();
  });

  test("other events and other dispatch refs keep their normal scan base", () => {
    for (const [event, ref] of [
      ["pull_request", QUEUE],
      ["merge_group", QUEUE],
      ["push", "refs/heads/main"],
      ["schedule", "refs/heads/main"],
      ["workflow_dispatch", "refs/heads/main"],
      ["workflow_dispatch", "refs/tags/v1.2.3"],
      ["workflow_dispatch", "refs/heads/feature/x"],
    ] as [string, string][]) {
      expect(dispatchBaseBranch({ event, ref }), event + " " + ref).toBeNull();
      expect(resolveDispatchScanBase({ event, ref, head: sha("c") })).toBeNull();
    }
  });

  test("a multi-commit secret hidden behind HEAD^1 is inside the merge-base range", () => {
    const fx = fixture();
    try {
      for (const ref of ["refs/heads/revert/x", QUEUE]) {
        const base = resolveDispatchScanBase({ event: "workflow_dispatch", ref, head: fx.head, cwd: fx.work });
        expect(base).toBe(fx.baseSha);
        const parent = git(fx.work, "rev-parse", fx.head + "^1").trim();
        expect(parent).not.toBe(fx.baseSha);
        expect(scan(fx.work, parent, fx.head), "HEAD^1 range misses the leak").toBe(0);
        expect(scan(fx.work, base as string, fx.head), "merge-base range finds the leak").not.toBe(0);
      }
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  }, T);

  test("an unresolvable merge base fails closed", () => {
    const missing = fixture({ base: "trunk" });
    const unrelated = fixture({ unrelated: true });
    try {
      expect(() => resolveDispatchScanBase({ event: "workflow_dispatch", ref: "refs/heads/revert/x", head: missing.head, cwd: missing.work })).toThrow();
      expect(() => resolveDispatchScanBase({ event: "workflow_dispatch", ref: "refs/heads/revert/x", head: unrelated.head, cwd: unrelated.work })).toThrow(/no merge base/);
      expect(() => resolveDispatchScanBase({ event: "workflow_dispatch", ref: "refs/heads/revert/x", head: "nope", cwd: missing.work })).toThrow();
    } finally {
      rmSync(missing.dir, { recursive: true, force: true });
      rmSync(unrelated.dir, { recursive: true, force: true });
    }
  }, T);

  test("the cli prints the base, prints nothing for other events, and exits 1 on a bad queue ref", () => {
    const fx = fixture();
    try {
      const run = (event: string, ref: string) =>
        spawnSync("node", [SCRIPT], { cwd: fx.work, encoding: "utf8", env: { ...process.env, EVENT_NAME: event, REF_NAME_FULL: ref, HEAD_SHA: fx.head } });
      const ok = run("workflow_dispatch", "refs/heads/revert/x");
      expect(ok.status).toBe(0);
      expect(ok.stdout.trim()).toBe(fx.baseSha);
      const other = run("pull_request", "refs/pull/1/merge");
      expect(other.status).toBe(0);
      expect(other.stdout).toBe("");
      expect(run("workflow_dispatch", "refs/heads/gh-readonly-queue/x").status).toBe(1);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  }, T);
});
