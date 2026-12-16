import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prependPath, writeShimmedExecutable } from "../../../core/src/__tests__/_harness.ts";
import { isAllowedGitUrl } from "../commands/clone.ts";

/**
 * `stack clone <url> [dir]` hands the URL to git and then says what to do in
 * the new checkout. The real CLI runs against a fake `git` that records its
 * argv and creates the checkout, so no test touches the network.
 */

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "index.ts");

const FAKE_GIT = `#!/bin/sh
printf '%s\\n' "$@" > "$FAKE_GIT_ARGV"
if [ -n "$FAKE_GIT_EXIT" ]; then exit "$FAKE_GIT_EXIT"; fi
mkdir -p "$4"
if [ -n "$FAKE_GIT_FILE" ]; then printf '%s' "$FAKE_GIT_CONTENT" > "$4/$FAKE_GIT_FILE"; fi
`;

const created: string[] = [];
afterEach(() => {
  while (created.length > 0) rmSync(created.pop() as string, { recursive: true, force: true });
});

/** What the fake git leaves in the checkout, or the status it fails with. */
interface Checkout {
  file?: string;
  content?: string;
  exit?: number;
}

function clone(args: string[], checkout: Checkout = {}) {
  const root = mkdtempSync(join(tmpdir(), "stack-clone-"));
  created.push(root);
  const bin = join(root, "bin");
  const cwd = join(root, "work");
  mkdirSync(bin);
  mkdirSync(cwd);
  writeShimmedExecutable(bin, "git", FAKE_GIT);
  const argvFile = join(root, "git-argv");
  const r = spawnSync(process.execPath, [CLI_ENTRY, "clone", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: prependPath(bin),
      HOME: root,
      NO_COLOR: "1",
      CI: "1",
      STACK_NO_UPDATE_CHECK: "1",
      STACK_TELEMETRY: "0",
      FAKE_GIT_ARGV: argvFile,
      FAKE_GIT_FILE: checkout.file ?? "",
      FAKE_GIT_CONTENT: checkout.content ?? "",
      FAKE_GIT_EXIT: checkout.exit === undefined ? "" : String(checkout.exit),
    },
    timeout: 20_000,
  });
  return {
    code: r.status,
    out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
    cwd,
    /** git's argv, or null when the CLI never ran git. */
    git: existsSync(argvFile) ? readFileSync(argvFile, "utf8").trimEnd().split("\n") : null,
  };
}

describe("stack clone: what git is asked to do", () => {
  test.each([
    ["https://github.com/owner/repo", "repo"],
    ["https://github.com/owner/repo.git", "repo"],
    ["https://github.com/owner/repo/", "repo"],
    ["https://github.com/owner/repo.git/", "repo"],
    ["http://git.internal.test/team/app.git", "app"],
    ["git@github.com:owner/repo.git", "repo"],
    ["git@github.com:repo.git", "repo"],
    ["ssh://git@github.com/owner/repo.git", "repo"],
  ])("%s clones into ./%s, as git itself would", (url, dir) => {
    const r = clone([url]);
    expect(r.code).toBe(0);
    // `--` keeps a crafted URL from ever being read as a git option.
    expect(r.git).toEqual(["clone", "--", url, dir]);
    expect(existsSync(join(r.cwd, dir))).toBe(true);
    expect(r.out).toContain(`Cloned to ${dir}.`);
  });

  test("an explicit directory wins over the inferred one", () => {
    const r = clone(["https://github.com/owner/repo", "my-app"]);
    expect(r.code).toBe(0);
    expect(r.git).toEqual(["clone", "--", "https://github.com/owner/repo", "my-app"]);
    expect(r.out).toContain("Cloned to my-app.");
  });
});

describe("stack clone: refusals never reach git", () => {
  test.each([
    "file:///etc/passwd",
    "FILE:///etc/passwd",
    "ext::sh -c 'touch pwned'",
    "./local-repo",
    "/abs/local-repo",
    "owner/repo",
    "git@github.com:owner/repo --upload-pack=evil",
  ])("refuses the URL %p", (url) => {
    const r = clone([url]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Refusing to clone");
    expect(r.git).toBeNull();
  });

  test.each(["../outside", "a/../../outside"])("refuses the target directory %p", (dir) => {
    const r = clone(["https://github.com/owner/repo", dir]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(`Refusing to clone into suspicious target path "${dir}"`);
    expect(r.git).toBeNull();
  });
});

describe("stack clone: after the checkout", () => {
  test("a committed .stack.toml is authoritative: points at doctor and exec, not scan", () => {
    const r = clone(["https://github.com/owner/repo"], {
      file: ".stack.toml",
      content: '[stack]\nversion = "1"\n',
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("this repo is Stack-aware");
    expect(r.out).toContain("cd repo");
    expect(r.out).toContain("stack doctor --fix");
    expect(r.out).toContain("stack exec -- ");
    expect(r.out).not.toContain("stack scan");
  });

  test("without a .stack.toml, lists the providers found in source and points at scan", () => {
    const r = clone(["https://github.com/owner/repo", "app"], {
      file: "package.json",
      content: '{"dependencies":{"@supabase/supabase-js":"^2","stripe":"^14"}}',
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("2 provider(s) detected in source (2 high-confidence)");
    expect(r.out).toContain("package.json:stripe");
    expect(r.out).toContain("package.json:@supabase/supabase-js");
    expect(r.out).toContain("cd app");
    expect(r.out).toContain("stack scan --auto");
    expect(r.out).not.toContain("Stack-aware");
  });

  test("a checkout with nothing recognisable points at stack init", () => {
    const r = clone(["https://github.com/owner/repo"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("No providers detected");
    expect(r.out).toContain("`stack init`");
    expect(r.out).toContain("Cloned to repo.");
  });

  test("a failed git clone exits 1 with git's status and never claims success", () => {
    const r = clone(["https://github.com/owner/private"], { exit: 128 });
    expect(r.code).toBe(1);
    expect(r.out).toContain("git clone exited 128");
    expect(r.out).toContain("`git ls-remote https://github.com/owner/private`");
    expect(r.out).not.toContain("Cloned to");
  });
});

// `stack clone` URL validation: rejects file://, --option-prefixed strings,
// ext:: transports and anything that is not https/http/ssh. Tests the real
// validator, not a copy, so drift cannot hide behind a passing suite.
describe("git URL allowlist", () => {
  test("accepts canonical forms", () => {
    expect(isAllowedGitUrl("https://github.com/ashlrai/ashlr-stack")).toBe(true);
    expect(isAllowedGitUrl("https://github.com/ashlrai/ashlr-stack.git")).toBe(true);
    expect(isAllowedGitUrl("http://git.internal/org/repo.git")).toBe(true);
    expect(isAllowedGitUrl("git@github.com:ashlrai/ashlr-stack.git")).toBe(true);
    expect(isAllowedGitUrl("ssh://git@github.com/ashlrai/ashlr-stack.git")).toBe(true);
  });

  test("rejects hostile prefixes and schemes", () => {
    expect(isAllowedGitUrl("--upload-pack=/bin/sh")).toBe(false);
    expect(isAllowedGitUrl("-u")).toBe(false);
    expect(isAllowedGitUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedGitUrl("FILE:///etc")).toBe(false);
    expect(isAllowedGitUrl("ext::sh -c 'touch /tmp/pwned'")).toBe(false);
    expect(isAllowedGitUrl("ftp://git.internal/repo")).toBe(false);
    expect(isAllowedGitUrl("./local-path")).toBe(false);
    expect(isAllowedGitUrl("/absolute/path")).toBe(false);
  });

  test("rejects empty and absurdly long strings", () => {
    expect(isAllowedGitUrl("")).toBe(false);
    expect(isAllowedGitUrl("a".repeat(3000))).toBe(false);
  });
});
