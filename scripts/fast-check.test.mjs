import { test } from "bun:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBaseRef } from "./fast-check.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("resolveBaseRef defaults to origin/main, accepts an explicit ref, and rejects flags", () => {
  assert.equal(resolveBaseRef([]), "origin/main");
  assert.equal(resolveBaseRef(["upstream/main"]), "upstream/main");
  assert.equal(resolveBaseRef(["--output=x"]), null);
  assert.equal(resolveBaseRef(["a", "b"]), null);
});

test("fast check detects package changes, isolates HOME, accepts a base ref, and reports type errors", () => {
  const temp = mkdtempSync(join(tmpdir(), "stack-fast-check-"));
  const callerHome = mkdtempSync(join(tmpdir(), "stack-fast-check-caller-"));
  try {
    // A minimal real workspace keeps this integration test fast and isolated.
    mkdirSync(join(temp, "scripts"));
    mkdirSync(join(temp, "packages", "sample"), { recursive: true });
    cpSync(join(root, "scripts", "fast-check.sh"), join(temp, "scripts", "fast-check.sh"));
    cpSync(join(root, "scripts", "fast-check.mjs"), join(temp, "scripts", "fast-check.mjs"));
    symlinkSync(join(root, "node_modules"), join(temp, "node_modules"), "dir");
    writeFileSync(join(temp, "packages/sample/package.json"), '{"name":"sample"}\n');
    writeFileSync(
      join(temp, "packages/sample/tsconfig.json"),
      '{"compilerOptions":{"strict":true,"skipLibCheck":true,"noEmit":true},"include":["*.ts"]}\n',
    );
    const source = join(temp, "packages/sample/index.ts");
    const homeMarker = join(temp, "seen-home.txt");
    writeFileSync(source, 'const value: string = "ok";\n');
    writeFileSync(
      join(temp, "packages/sample/home.test.ts"),
      `import { expect, test } from "bun:test";\nimport { writeFileSync } from "node:fs";\ntest("home is isolated", () => {\n  writeFileSync(${JSON.stringify(homeMarker)}, process.env.HOME ?? "");\n  expect(process.env.HOME).toBe(process.env.USERPROFILE);\n  expect(process.env.HOME).not.toBe(${JSON.stringify(callerHome)});\n});\n`,
    );
    const git = (...args) => execFileSync("git", args, { cwd: temp, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "baseline");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("update-ref", "refs/remotes/upstream/main", "HEAD");
    const check = (...args) =>
      spawnSync("bash", ["scripts/fast-check.sh", ...args], {
        cwd: temp,
        encoding: "utf8",
        env: { ...process.env, HOME: callerHome, USERPROFILE: callerHome },
      });

    const clean = check();
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    assert.match(clean.stdout, /PASS no changed packages/);
    assert.match(clean.stdout, /Total: \d+s/);

    const badRef = check("--not-a-ref");
    assert.equal(badRef.status, 1);

    writeFileSync(source, 'const value: string = "changed";\n');
    const upstreamPass = check("upstream/main");
    assert.equal(upstreamPass.status, 0, upstreamPass.stdout + upstreamPass.stderr);
    assert.match(upstreamPass.stdout, /PASS sample typecheck/);
    assert.match(upstreamPass.stdout, /PASS sample test/);
    assert.notEqual(readFileSync(homeMarker, "utf8"), callerHome);

    // Commits advancing origin/main after branching should not trigger unrelated packages.
    git("checkout", "-q", "-b", "feature");
    writeFileSync(source, 'const value: string = "ok";\n');
    git("checkout", "-q", "main");
    mkdirSync(join(temp, "packages", "other"), { recursive: true });
    writeFileSync(join(temp, "packages/other/package.json"), '{"name":"other"}\n');
    writeFileSync(join(temp, "packages/other/index.ts"), "export const other = 1;\n");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "add", "packages/other");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "upstream");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-q", "feature");
    const afterAdvance = check();
    assert.equal(afterAdvance.status, 0, afterAdvance.stdout + afterAdvance.stderr);
    assert.match(afterAdvance.stdout, /PASS no changed packages/);

    writeFileSync(source, "const value: string = 123;\n");
    const broken = check();
    assert.equal(broken.status, 1, broken.stdout + broken.stderr);
    assert.match(broken.stdout, /FAIL sample typecheck/);
    assert.match(broken.stdout, /PASS sample test/);
    assert.match(broken.stdout, /Total: \d+s/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
    rmSync(callerHome, { recursive: true, force: true });
  }
}, 120_000);
