import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

test("the Vercel build decision follows site fact inputs outside packages/site", () => {
  const repo = mkdtempSync(join(tmpdir(), "stack-site-inputs-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const script = "scripts/vercel-ignore-site.sh";
  try {
    mkdirSync(join(repo, "scripts"));
    copyFileSync(join(import.meta.dir, "vercel-ignore-site.sh"), join(repo, script));
    git("init", "-q");
    git("add", ".");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("-c", "commit.gpgsign=false", "commit", "-qm", "fixture");
    for (const [path, expected] of [
      ["docs/unrelated.md", 0],
      ["README.md", 1],
      ["scripts/freshness/lib.mjs", 1],
      ["templates/new/stack.toml", 1],
      ["packages/plugin/commands/example.md", 1],
      ["docs/getting-started-ecosystem.md", 1],
    ] as const) {
      mkdirSync(join(repo, dirname(path)), { recursive: true });
      writeFileSync(join(repo, path), "fixture");
      git("add", path);
      // A tree is enough for git diff. Compare just this input to HEAD.
      const previous = git("write-tree");
      const run = spawnSync("sh", [script], {
        cwd: repo,
        env: { ...process.env, VERCEL_GIT_PREVIOUS_SHA: previous },
      });
      expect(run.status, path).toBe(expected);
      git("reset", "-q", "HEAD", "--", path);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
