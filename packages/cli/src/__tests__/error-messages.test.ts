import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { phantomInstallCommand, phantomInstallFix } from "@ashlr/stack-core/errors";
import { takeDebugFlag } from "../lib/run-cli.ts";
import { CLI_ENTRY, tmpDirs } from "./_cli.ts";
import { prependPath, writePhantomShim } from "./_phantom-shim.ts";

/**
 * The errors users hit most must say what happened and the exact command that
 * fixes it, on one screen and without a stack trace. Each case runs the real
 * CLI in a throwaway project.
 */

const newTmp = tmpDirs();

const tmp = () => newTmp("stack-errmsg-");

const STACK_TOML = (services = "") =>
  `[stack]\nversion = "1"\nproject_id = "stk_test01"\n${services}\n[[environments]]\nname = "dev"\ndefault = true\n`;

function project(services = ""): string {
  const dir = tmp();
  writeFileSync(join(dir, ".stack.toml"), STACK_TOML(services));
  return dir;
}

function stack(args: string[], cwd: string, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      NO_COLOR: "1",
      CI: "1",
      STACK_NO_UPDATE_CHECK: "1",
      STACK_TELEMETRY: "0",
      ...env,
    },
    timeout: 20_000,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  // No stack frames by default on any of these paths.
  expect(out).not.toMatch(/^\s+at .+:\d+:\d+\)?$/m);
  return { code: r.status, out };
}

/** A bin dir whose `phantom` answers --version and lists an empty vault. */
function phantomBin(): string {
  const bin = join(tmp(), "bin");
  mkdirSync(bin);
  writePhantomShim(
    bin,
    `#!/bin/sh
case "$1" in
  --version) echo "phantom 0.7.9";;
  list) echo '[]';;
  status) echo '{"schema_version":1,"inspection":"metadata-only","initialized":true}';;
  *) exit 0;;
esac
`,
  );
  return bin;
}

describe("actionable errors", () => {
  test("clone: a disallowed URL shows a working example", () => {
    const r = stack(["clone", "file:///etc"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain('Refusing to clone "file:///etc"');
    expect(r.out).toContain("`stack clone https://github.com/owner/repo`");
  });

  test("clone: an existing target names both ways forward", () => {
    const dir = tmp();
    mkdirSync(join(dir, "repo"));
    const r = stack(["clone", "https://github.com/owner/repo"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('Target directory "repo" already exists');
    expect(r.out).toContain("`stack clone https://github.com/owner/repo <dir>`");
    expect(r.out).toContain("`stack scan`");
  });

  test("clone: missing git says to install it", () => {
    const dir = tmp();
    const emptyBin = join(dir, "empty-bin");
    mkdirSync(emptyBin);
    const r = spawnSync(
      process.execPath,
      [CLI_ENTRY, "clone", "https://github.com/owner/repo", "out"],
      {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: emptyBin, HOME: dir, NO_COLOR: "1", CI: "1", STACK_TELEMETRY: "0" },
      },
    );
    const out = `${r.stdout}${r.stderr}`;
    expect(r.status).toBe(1);
    expect(out).toContain("Could not run git");
    expect(out).toContain("Install git");
  });

  test("recommend: no query shows the command to run", () => {
    const r = stack(["recommend"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("No query, nothing to recommend.");
    expect(r.out).toContain('`stack recommend "B2B SaaS with auth, AI, and payments"`');
  });

  test("remove --all-orphans outside a project points at stack init", () => {
    const r = stack(["remove", "--all-orphans"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("No .stack.toml in the current directory");
    expect(r.out).toContain("`stack init`");
  });

  test("import: a missing env file shows the --from form", () => {
    const r = stack(["import", "--from", "nope.env"], project());
    expect(r.code).toBe(1);
    expect(r.out).toContain("nope.env not found.");
    expect(r.out).toContain("`stack import --from .env.local`");
  });

  test("add --use with an empty id shows the full command", () => {
    // Pass --use= rather than ["--use", ""] because Bun 1.2.0's spawnSync drops empty-string argv entries.
    const r = stack(["add", "vercel", "--use=", "--dry-run"], project());
    expect(r.code).toBe(1);
    expect(r.out).toContain("`stack add vercel --use <resource-id>`");
    expect(r.out).toContain("Drop --use to create a new one.");
  });

  test("env export: an existing .env.example names --force and --stdout", () => {
    const dir = project();
    writeFileSync(join(dir, ".env.example"), "KEEP=1\n");
    const r = stack(["env", "export", "--example"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain(".env.example already exists and was left unchanged.");
    expect(r.out).toContain("`stack env export --example --force`");
  });

  test("env diff: missing secrets say how to load them", () => {
    const dir = project(
      '\n[services.vercel]\nprovider = "vercel"\nresource_id = "prj_test"\nsecrets = ["VERCEL_TOKEN"]\n',
    );
    const r = stack(["env", "diff"], dir, { PATH: prependPath(phantomBin()) });
    expect(r.code).toBe(1);
    expect(r.out).toContain("VERCEL_TOKEN");
    expect(r.out).toContain("1 declared secret(s) are not in the Phantom vault");
    expect(r.out).toContain("`stack import --from .env`");
    expect(r.out).toContain("`stack doctor --fix`");
  });

  test("templates apply: a failed service is named, with the rerun command", () => {
    // supabase needs a login, which a non-interactive run cannot do, so its
    // add fails without any network call.
    const dir = tmp();
    const r = stack(["templates", "apply", "nextjs-supabase-posthog"], dir, {
      PATH: prependPath(phantomBin()),
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/\d+ added, \d+ skipped, \d+ failed \(.*supabase.*; reasons above\)/);
    expect(r.out).toContain("`stack templates apply nextjs-supabase-posthog` again");
  }, 30_000);

  test("swap: a failed provision says the old provider is untouched and how to retry", () => {
    const dir = project(
      '\n[services.clerk]\nprovider = "clerk"\nresource_id = "app_test"\nsecrets = ["CLERK_SECRET_KEY"]\n',
    );
    const r = stack(["swap", "clerk", "auth0"], dir, { PATH: prependPath(phantomBin()) });
    expect(r.code).toBe(1);
    expect(r.out).toContain("Failed to provision auth0:");
    expect(r.out).toContain(
      "clerk is unchanged; fix the cause, then run `stack swap clerk auth0` again.",
    );
  }, 30_000);

  test("a malformed .stack.toml names the file and line, without a code frame", () => {
    const dir = tmp();
    writeFileSync(join(dir, ".stack.toml"), '[stack]\nversion = "1"\nthis is [not toml\n');
    for (const args of [["list"], ["info", "x"]]) {
      const r = stack(args, dir);
      expect(r.code).toBe(1);
      expect(r.out).toContain(".stack.toml is not valid TOML at line 3:");
      expect(r.out).toContain("Fix the syntax at that line (it is plain TOML), then retry.");
      expect(r.out).not.toContain("Invalid TOML document");
      expect(r.out).not.toContain("    ^");
    }
  });

  test("a wrong-typed .stack.toml field names the key and the fix, with no trace", () => {
    const dir = tmp();
    writeFileSync(
      join(dir, ".stack.toml"),
      '[services.supabase]\nprovider = "supabase"\nsecrets = "SUPABASE_URL"\n',
    );
    const expected =
      '.stack.toml: `services.supabase.secrets` must be a list of secret names, but it is a string. Write it as `secrets = ["NAME_ONE", "NAME_TWO"]`, then retry.';
    for (const args of [["list"], ["status"], ["info", "supabase"], ["deps"]]) {
      const r = stack(args, dir);
      expect(r.code).toBe(1);
      expect(r.out).toContain(expected);
      expect(r.out).not.toMatch(/^\s+at /m);
    }
    // --json carries the same sentence; doctor reports a failed config check
    // instead of a stack with no secrets.
    const json = stack(["list", "--json"], dir);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.out).error).toContain(expected);
    const doctor = stack(["doctor"], dir, { PATH: prependPath(phantomBin()) });
    expect(doctor.code).toBe(1);
    expect(doctor.out).toContain("`services.supabase.secrets` must be a list of secret names");
    expect(doctor.out).not.toContain("All services healthy.");
  }, 30_000);

  test("login: a mistyped provider suggests the real one", () => {
    const r = stack(["login", "anthropc"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      'No provider registered for "anthropc". Did you mean `stack login anthropic`? Run `stack providers` to list them.',
    );
  });

  test("info: a mistyped service suggests the configured one", () => {
    const dir = project('\n[services.supabase]\nprovider = "supabase"\n');
    const r = stack(["info", "supabse"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Did you mean supabase?");
  });

  test("swap and projects register outside a project name the path they looked at", () => {
    for (const args of [
      ["swap", "clerk", "auth0"],
      ["projects", "register"],
    ]) {
      const r = stack(args, tmp());
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/No \.stack\.toml at \S+\.stack\.toml\. Run `stack init` first\./);
    }
  });

  test("a project subdirectory names the root to cd to, not `stack init`", () => {
    const root = project();
    const sub = join(root, "src", "lib");
    mkdirSync(sub, { recursive: true });
    for (const args of [["list"], ["exec", "--", "true"]]) {
      const r = stack(args, sub);
      expect(r.code).toBe(1);
      expect(r.out).toContain("Stack reads it from the current directory only");
      expect(r.out).toContain("run `cd ");
      expect(r.out).not.toContain("Run `stack init` first");
    }
  });

  test("apply: no saved recipes shows the command that saves one", () => {
    const r = stack(["apply"], project());
    expect(r.code).toBe(1);
    expect(r.out).toContain("No recipes in .stack/recipes, so there is nothing to apply.");
    expect(r.out).toContain('`stack recommend "<what you are building>" --save`');
  });

  test("init: an existing .stack.toml names both ways forward", () => {
    const r = stack(["init"], project());
    expect(r.code).toBe(1);
    expect(r.out).toContain("so nothing was written");
    expect(r.out).toContain("`stack status`");
    expect(r.out).toContain("`stack init --force`");
  });

  test("init --template: a failed service shows the command that retries", () => {
    const r = stack(["init", "--template", "litellm-gateway"], tmp(), {
      PATH: prependPath(phantomBin()),
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain("Some services failed to provision:");
    expect(r.out).toContain(
      "Fix the cause, then run `stack init --template litellm-gateway --force` again.",
    );
  }, 30_000);

  test("a bad --template reports only its own error, not the Phantom warning", () => {
    const r = stack(["init", "--template", "litellm-gatewy"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("Unknown template: litellm-gatewy.");
    expect(r.out).not.toContain("isn't on your PATH");
  });

  test("a mistyped template suggests the real one", () => {
    for (const args of [
      ["init", "--template", "litellm-gatewy"],
      ["templates", "apply", "litellm-gatewy"],
    ]) {
      const r = stack(args, tmp());
      expect(r.code).toBe(1);
      expect(r.out).toContain(
        "Unknown template: litellm-gatewy. Did you mean litellm-gateway? Run `stack templates list` for the names.",
      );
    }
  });

  test("remove: no service name shows each form of the command", () => {
    const dir = project();
    const plain = stack(["remove"], dir);
    expect(plain.code).toBe(1);
    const json = stack(["remove", "--json"], dir);
    expect(json.code).toBe(1);
    for (const out of [plain.out, json.out]) {
      expect(out).toContain("Missing service name, so nothing was removed.");
      expect(out).toContain("`stack remove <service>` (names are in `stack list`)");
      expect(out).toContain("`stack remove --all`");
    }
  });

  test("sync: a missing --platform shows the command form", () => {
    const r = stack(["sync"], project());
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      "Missing required argument: --platform. Usage: `stack sync --platform <platform>`.",
    );
  });

  test("without Phantom, every surface gives the same install command for this platform", () => {
    const dir = project();
    const emptyBin = join(dir, "empty-bin");
    mkdirSync(emptyBin);
    // `stack exec` needs a POSIX toolchain on PATH but must not find phantom.
    const env = { PATH: emptyBin };
    const sentence = `Phantom Secrets is not installed (no \`phantom\` on PATH), and Stack keeps every secret in it. ${phantomInstallFix()}, then retry.`;
    const command = phantomInstallCommand() ?? phantomInstallFix();
    for (const args of [
      ["exec", "--", "true"],
      ["import", "--from", ".stack.toml"],
    ]) {
      const r = stack(args, dir, env);
      expect(r.code).toBe(1);
      expect(r.out).toContain(sentence);
    }
    for (const args of [["add", "openai"], ["doctor"], ["status"], ["env"]]) {
      expect(stack(args, dir, env).out).toContain(command);
    }
  });

  test("a project with no Phantom vault names `phantom init --empty` once", () => {
    const bin = join(tmp(), "bin");
    mkdirSync(bin);
    writePhantomShim(
      bin,
      `#!/bin/sh
case "$1" in
  --version) echo "phantom 0.7.9";;
  status) echo '{"schema_version":1,"inspection":"metadata-only","initialized":false}';;
  *) exit 0;;
esac
`,
    );
    const r = stack(["add", "openai"], project(), { PATH: prependPath(bin) });
    expect(r.code).toBe(1);
    expect(r.out).toContain("This project has no Phantom vault yet");
    expect(r.out.match(/phantom init --empty/g)).toHaveLength(1);
    expect(r.out).toContain("Run `phantom init --empty` in your own terminal, then retry.");
  });

  test("sync: an unsupported platform shows a working command", () => {
    const r = stack(["sync", "--platform", "heroku"], project());
    expect(r.code).toBe(1);
    expect(r.out).toContain('Unsupported platform "heroku"; nothing was synced.');
    expect(r.out).toContain("`stack sync --platform vercel`");
  });

  test("sync: a platform that is not in the stack says to add it, then sync", () => {
    const r = stack(["sync", "--platform", "vercel"], project(), {
      PATH: prependPath(phantomBin()),
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain("No vercel project in .stack.toml, so there is nowhere to sync to.");
    expect(r.out).toContain("Run `stack add vercel`, then `stack sync --platform vercel` again.");
  });

  test("completion: an unsupported shell shows a working command", () => {
    const r = stack(["completion", "tcsh"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("Unsupported shell: tcsh.");
    expect(r.out).toContain("`stack completion zsh`");
  });

  test("worktree-disk: outside a repository says why and names --repo", () => {
    const r = stack(["worktree-disk"], tmp(), { GIT_CEILING_DIRECTORIES: tmpdir() });
    expect(r.code).toBe(1);
    expect(r.out).toContain("Cannot list worktrees in ");
    expect(r.out).toContain("not a git repository");
    expect(r.out).toContain("`stack worktree-disk --repo <path>`");
  });

  test("env --json without Phantom gives the install command", () => {
    const dir = project();
    const emptyBin = join(dir, "empty-bin");
    mkdirSync(emptyBin);
    for (const args of [
      ["env", "show", "--json"],
      ["env", "diff", "--json"],
    ]) {
      const r = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: emptyBin, HOME: dir, NO_COLOR: "1", CI: "1", STACK_TELEMETRY: "0" },
      });
      expect(r.status).toBe(1);
      expect(JSON.parse(r.stdout).error).toBe(
        `Phantom Secrets is not installed (no \`phantom\` on PATH), and Stack keeps every secret in it. ${phantomInstallFix()}, then retry.`,
      );
    }
  });

  test("import: a bad line says nothing was imported; --json names --from", () => {
    const dir = project();
    writeFileSync(join(dir, ".env"), "not an assignment\n");
    const bad = stack(["import", "--dryRun"], dir);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("Invalid .env input on line 1:");
    expect(bad.out).toContain("Nothing was imported; fix that line and run the import again.");

    const missing = stack(["import", "--json", "--from", "nope.env"], dir);
    expect(missing.code).toBe(1);
    expect(missing.out).toContain("`stack import --from .env.local --json`");
  });

  test("a .stack.toml that is a directory says what to remove", () => {
    const dir = tmp();
    mkdirSync(join(dir, ".stack.toml"));
    const r = stack(["list"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain(".stack.toml: it is a directory, not a file.");
    expect(r.out).toContain("Remove or rename it, then retry.");
  });

  test("init against an unwritable config names the file and the fix", () => {
    // `.stack.local.toml` as a directory fails the write portably — no chmod.
    const dir = tmp();
    mkdirSync(join(dir, ".stack.local.toml"));
    const r = stack(["init", "--noInteractive"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Cannot write");
    expect(r.out).toContain(".stack.local.toml");
    expect(r.out).toContain("it is a directory, not a file");
  });

  test("import --from a directory says to point at an env file", () => {
    const r = stack(["import", "--from", ".", "--dryRun"], project());
    expect(r.code).toBe(1);
    expect(r.out).toContain("it is a directory, not a file");
    expect(r.out).toContain("`stack import --from .env.local`");
  });

  test("scan: an unreadable manifest names the file and the fix", () => {
    const dir = tmp();
    mkdirSync(join(dir, "go.mod"));
    const r = stack(["scan"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("go.mod: it is a directory, not a file");
    expect(r.out).toContain("Remove or rename it, then retry.");
  });

  test("import --from an absolute path reads that path, not one under the cwd", () => {
    const dir = project();
    const outside = join(tmp(), "outside.env");
    writeFileSync(outside, "not an assignment\n");
    for (const args of [
      ["import", "--from", outside, "--dryRun"],
      ["import", "--json", "--from", outside, "--dryRun"],
    ]) {
      const r = stack(args, dir);
      expect(r.code).toBe(1);
      // The file was found and parsed: the line error, not "not found".
      expect(r.out).toContain("Invalid .env input on line 1:");
      expect(r.out).not.toContain("not found");
    }
  });

  test("scan --path: a missing path and a file get different fixes", () => {
    const dir = tmp();
    const missing = stack(["scan", "--path", "nope"], dir);
    expect(missing.code).toBe(1);
    expect(missing.out).toContain(
      'Path "nope" does not exist. Check the spelling, or run `stack scan` from your project root.',
    );

    writeFileSync(join(dir, "package.json"), "{}");
    const file = stack(["scan", "--path", "package.json"], dir);
    expect(file.code).toBe(1);
    expect(file.out).toContain(
      'Path "package.json" is a file, not a directory. Pass the project folder instead, for example `stack scan --path .`.',
    );
  });

  test("scan --confidence: an unknown tier shows a working command", () => {
    const r = stack(["scan", "--confidence", "hgih"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      'Unknown confidence "hgih". Use one of: low, medium, high, for example `stack scan --confidence medium`.',
    );
  });

  test("swap and login: a service name points at the provider behind it", () => {
    const dir = project('\n[services.db]\nprovider = "supabase"\n');
    const swap = stack(["swap", "db", "neon", "--dryRun"], dir);
    expect(swap.code).toBe(1);
    expect(swap.out).toContain(
      '"db" is a service in this stack that uses provider supabase; swap takes provider names, so run `stack swap supabase neon`.',
    );
    const login = stack(["login", "db"], dir);
    expect(login.code).toBe(1);
    expect(login.out).toContain(
      '"db" is a service in this stack, not a provider; it uses supabase. Run `stack login supabase`.',
    );
    // A plain typo outside any service keeps the nearest-name suggestion.
    expect(stack(["swap", "supabse", "neon", "--dryRun"], dir).out).toContain(
      "Did you mean `stack swap supabase neon`?",
    );
  });

  test("swap: a service that is not in the stack offers stack add", () => {
    const r = stack(["swap", "clerk", "auth0", "--dryRun"], project());
    expect(r.code).toBe(1);
    expect(r.out).toContain('"clerk" is not in this stack, so there is nothing to swap from.');
    expect(r.out).toContain("Run `stack add auth0` to add auth0 directly");

    // When the target is already configured, `stack add` would be wrong advice.
    const both = stack(
      ["swap", "clerk", "auth0", "--dryRun"],
      project('\n[services.auth0]\nprovider = "auth0"\n'),
    );
    expect(both.code).toBe(1);
    expect(both.out).toContain("auth0 is already configured; run `stack list` to see the stack.");
    expect(both.out).not.toContain("stack add auth0");
  });

  test("swap: a category mismatch names the providers command for that category", () => {
    const r = stack(
      ["swap", "clerk", "resend", "--dryRun"],
      project('\n[services.clerk]\nprovider = "clerk"\n'),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("Both providers must be in the same category;");
    expect(r.out).toContain("run `stack providers --category Auth` for alternatives to clerk.");
  });

  test("deps: an empty stack says how to add a service", () => {
    const r = stack(["deps"], project());
    expect(r.code).toBe(0);
    expect(r.out).toContain("No services yet. Add one with `stack add <provider>`");
  });

  test("projects where with an unknown name points at projects list", () => {
    const r = stack(["projects", "where", "nothing-here"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain('No registered project named "nothing-here".');
    expect(r.out).toContain("`stack projects list`");
  });

  test("add: an unknown provider names it and a working command", () => {
    const r = stack(["add", "notaprovider"], project());
    expect(r.code).toBe(1);
    expect(r.out).toContain('Unknown provider "notaprovider"');
    expect(r.out).toContain("`stack add supabase`");
  });

  test("fleet-act: a bad verb shows the verbs and a working command", () => {
    const r = stack(["fleet-act", "bogus"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("pause, resume, kill, reassign, slots or steer");
    expect(r.out).toContain("`stack fleet-act slots --lane devin --slots 2`");
  });

  test("fleet-act: a missing --lane names the flag to pass", () => {
    const r = stack(["fleet-act", "slots", "--slots", "2"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("lane must be a 1–128 character identifier");
    expect(r.out).toContain("`--lane <value>`");
  });

  test("fleet-act: an unexpected flag names the fields the verb takes", () => {
    const r = stack(["fleet-act", "pause", "--lane", "devin", "--job", "RQ-1"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("Unexpected field for pause: job");
    expect(r.out).toContain("pause takes: lane");
  });

  test("fleet-act: a bad --slots shows the accepted form", () => {
    const r = stack(["fleet-act", "slots", "--lane", "devin", "--slots", "-1"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("slots must be a nonnegative integer");
    expect(r.out).toContain("`--slots 2`");
  });

  test("fleet-stream: a bad --port shows the accepted range", () => {
    const r = stack(["fleet-stream", "--sse", "--port", "nope"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("--port must be an integer from 0 to 65535");
    expect(r.out).toContain("`--port 8788`");
  });

  test("fleet-waste: a bad --hours shows the accepted form", () => {
    const r = stack(["fleet-waste", "--hours", "nope"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("--hours must be a positive number");
    expect(r.out).toContain("`stack fleet-waste --hours 24`");
  });

  test("fleet-match: a bad --role lists the roles", () => {
    const r = stack(["fleet-match", "--role", "bogus"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("Invalid --role; expected one of:");
    expect(r.out).toContain("planner, implementer, reviewer, release-verifier");
  });

  test("fleet-match: a bad --job id shows the accepted shape", () => {
    const r = stack(["fleet-match", "--job", "a b"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("Invalid --job id");
    expect(r.out).toContain("RQ-123");
  });

  test("doctor: a corrupt .stack.toml fails, it does not read as absent", () => {
    const dir = tmp();
    writeFileSync(join(dir, ".stack.toml"), '[stack]\nversion = "1"\nthis is [not toml\n');
    const r = stack(["doctor"], dir, { PATH: prependPath(phantomBin()) });
    expect(r.code).toBe(1);
    expect(r.out).toContain(".stack.toml");
    expect(r.out).toContain("not valid TOML at line 3");
    expect(r.out).not.toContain("(no .stack.toml)");
    expect(r.out).not.toContain("All services healthy.");
  });

  test("doctor --reconcile: a corrupt .stack.toml fails instead of claiming no drift", () => {
    const dir = tmp();
    writeFileSync(join(dir, ".stack.toml"), '[stack]\nversion = "1"\nthis is [not toml\n');
    for (const args of [
      ["doctor", "--reconcile"],
      ["doctor", "--reconcile", "--json"],
    ]) {
      const r = stack(args, dir);
      expect(r.code).toBe(1);
      expect(r.out).toContain("not valid TOML");
      expect(r.out).not.toContain("No drift");
      expect(r.out).not.toContain("in-sync");
    }
  });

  test("remove --all-orphans: a corrupt .stack.toml names the real error, not stack init", () => {
    const dir = tmp();
    writeFileSync(join(dir, ".stack.toml"), '[stack]\nversion = "1"\nthis is [not toml\n');
    const r = stack(["remove", "--all-orphans"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("not valid TOML");
    expect(r.out).not.toContain("stack init");
  });

  test("doctor --reconcile: a missing .stack.toml still reports drift against source", () => {
    // Only a *broken* config is an error; no config at all means nothing is
    // configured and detected providers are genuinely untracked.
    const r = stack(["doctor", "--reconcile"], tmp());
    expect(r.code).toBe(0);
    expect(r.out).toContain("No drift");
  });

  test("fleet-collisions: a missing --file says how to generate it", () => {
    const r = stack(["fleet-collisions", "--file", "nope.json"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("cannot read nope.json: it does not exist.");
    expect(r.out).toContain(
      "`gh pr list --repo <owner/repo> --state all --json number,state,mergeable,files > prs.json`",
    );
  });

  test("fleet-collisions: bad JSON and a wrong shape name the producing command", () => {
    const dir = tmp();
    writeFileSync(join(dir, "bad.json"), "not json\n");
    const bad = stack(["fleet-collisions", "--file", "bad.json"], dir);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("bad.json is not valid JSON");
    expect(bad.out).toContain("gh pr list --repo <owner/repo>");

    writeFileSync(join(dir, "wrong.json"), "{}");
    const wrong = stack(["fleet-collisions", "--file", "wrong.json"], dir);
    expect(wrong.code).toBe(1);
    expect(wrong.out).toContain("wrong.json is not the shape this report needs");
    expect(wrong.out).toContain("Expected a gh PR JSON array");
    expect(wrong.out).toContain("gh pr list --repo <owner/repo>");
  });

  test("fleet-sheet-status: --execution and --expect errors show the accepted form", () => {
    const dir = tmp();
    const exec = stack(["fleet-sheet-status", "--execution="], dir);
    expect(exec.code).toBe(1);
    expect(exec.out).toContain("--execution needs the executionId of a job-run record");
    expect(exec.out).toContain("`stack fleet-sheet-status --execution");

    const expect_ = stack(["fleet-sheet-status", "--expect", "nope"], dir);
    expect(expect_.code).toBe(1);
    expect(expect_.out).toContain("--expect must be a positive number of milliseconds");
    expect(expect_.out).toContain("`stack fleet-sheet-status --expect 3600000`");
  });

  test("onboard: an unknown --client shows a working command", () => {
    const r = stack(["onboard", "--client", "bogus"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("Unknown client: bogus");
    expect(r.out).toContain("`stack onboard --client claude,codex`");
  });

  test("exec: --as without -- shows the full usage and a working example", () => {
    const r = stack(["exec", "--as", "work", "npm", "run", "dev"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("Usage: stack exec --as <alias> -- <command>");
    expect(r.out).toContain("`stack exec --as work -- npm run dev`");
  });

  test("import: an `export` line names the prefix to remove", () => {
    const dir = project();
    writeFileSync(join(dir, ".env"), "export API_KEY=abc\n");
    const r = stack(["import", "--dryRun"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("Invalid .env input on line 1:");
    expect(r.out).toContain("must not start with `export`; remove the prefix");
    expect(r.out).toContain("Nothing was imported; fix that line and run the import again.");
  });
});

describe("--debug", () => {
  test("a command-level catch honors it too: `stack add` prints the stack", () => {
    // The command's own catch (outroErrorFrom) used to swallow the stack even
    // with STACK_DEBUG — only the top-level boundary printed it.
    const dir = project();
    const r = spawnSync(process.execPath, [CLI_ENTRY, "add", "notaprovider"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        NO_COLOR: "1",
        CI: "1",
        STACK_NO_UPDATE_CHECK: "1",
        STACK_TELEMETRY: "0",
        STACK_DEBUG: "1",
      },
      timeout: 20_000,
    });
    const out = `${r.stdout}${r.stderr}`;
    expect(r.status).toBe(1);
    expect(out).toContain('Unknown provider "notaprovider"');
    expect(out).toMatch(/^\s+at /m);
  });

  test("a failing command is one line without it and adds the stack with it", () => {
    const dir = tmp();
    const plain = stack(["list"], dir);
    expect(plain.code).toBe(1);
    expect(plain.out).toContain("Run `stack init` first.");

    const r = spawnSync(process.execPath, [CLI_ENTRY, "list", "--debug"], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: dir, NO_COLOR: "1", STACK_TELEMETRY: "0" },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Run `stack init` first.");
    expect(r.stderr).not.toContain("Unknown option");
    expect(r.stderr).toMatch(/^\s+at /m);
  });

  test("a directory given to `stack scan` points at --path", () => {
    const r = stack(["scan", "./app"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("Pass it as `stack scan --path ./app`.");
    expect(r.out).not.toContain("Quote a value");
  });

  test("an unknown subcommand lists the valid ones", () => {
    const r = stack(["templates", "show"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("Unknown command `show`. Use one of: list, apply.");
  });

  test("a short unknown command is not matched to an unrelated one", () => {
    const r = stack(["mcp"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain("Unknown command `mcp`. Run `stack --help` to list commands.");
    expect(r.out).not.toContain("Did you mean");
  });

  test("an unknown category suggests the nearest and the list", () => {
    const r = stack(["providers", "--category", "databse"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain('Unknown category "databse". Did you mean database?');
    expect(r.out).toContain("Run `stack providers`");
  });

  test.each([
    ["help", "stack --help"],
    ["create", "stack init"],
    ["connect", "stack add <provider>"],
    ["whoami", "stack status"],
    ["verify", "stack doctor"],
    ["config", "stack status"],
  ])("a verb from another CLI (%s) points at `%s`", (verb, command) => {
    const r = stack([verb], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain(`Unknown command \`${verb}\`. Did you mean \`${command}\`?`);
  });

  test("an option missing its value shows the form to type", () => {
    const r = stack(["add", "vercel", "--use"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      "Option --use for `stack add` requires a value, for example `stack add --use <value>`.",
    );
  });

  test("takeDebugFlag leaves wrapped commands' own --debug alone", () => {
    expect(takeDebugFlag(["list", "--debug"])).toEqual({ argv: ["list"], debug: true });
    expect(takeDebugFlag(["--debug", "list"])).toEqual({ argv: ["list"], debug: true });
    expect(takeDebugFlag(["list"])).toEqual({ argv: ["list"], debug: false });
    expect(takeDebugFlag(["exec", "--", "node", "--debug"])).toEqual({
      argv: ["exec", "--", "node", "--debug"],
      debug: false,
    });
    expect(takeDebugFlag(["exec", "node", "--debug"])).toEqual({
      argv: ["exec", "node", "--debug"],
      debug: false,
    });
    expect(takeDebugFlag(["--debug", "exec", "node", "--debug"])).toEqual({
      argv: ["exec", "node", "--debug"],
      debug: true,
    });
  });
});

describe("actionable errors: config-named providers, doctor --install, fleet reports", () => {
  const UNKNOWN_PROVIDER =
    'Service "web" in .stack.toml uses provider "vercl", which Stack does not know. Did you mean vercel? Set `provider` under [services.web] to a name from `stack providers`, or drop the entry with `stack remove web`.';
  const WEB_SERVICE = '\n[services.web]\nprovider = "vercl"\nsecrets = []\n';

  test.each([["info"], ["open"]])(
    "%s: a service whose provider is unknown points at its .stack.toml entry",
    (command) => {
      const r = stack([command, "web"], project(WEB_SERVICE));
      expect(r.code).toBe(1);
      expect(r.out).toContain(UNKNOWN_PROVIDER);
      // The provider name was never typed, so "No provider registered" explained nothing.
      expect(r.out).not.toContain("No provider registered");
    },
  );

  test("info --json: an unknown provider keeps one JSON object with the same fix", () => {
    const r = spawnSync(process.execPath, [CLI_ENTRY, "info", "web", "--json"], {
      cwd: project(WEB_SERVICE),
      encoding: "utf8",
      env: { PATH: tmp(), HOME: tmp(), NO_COLOR: "1", CI: "1", STACK_NO_UPDATE_CHECK: "1" },
      timeout: 20_000,
    });
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout)).toEqual({
      schema: "ashlr.stack.error/v1",
      error: UNKNOWN_PROVIDER,
    });
  });

  test("doctor: a service is checked against the provider its entry names", async () => {
    const { checkService } = await import("../commands/doctor.ts");
    const ctx = { cwd: tmp(), interactive: false, log: () => {} };
    const typo = await checkService(
      "web",
      { provider: "vercl", secrets: [], created_at: "2026-01-01T00:00:00Z" },
      ctx,
      undefined,
    );
    expect(typo).toEqual({ name: "web", status: "error", detail: UNKNOWN_PROVIDER });
    // `[services.web]` with a real provider used to fail as `No provider registered for "web"`.
    const real = await checkService(
      "web",
      { provider: "vercel", secrets: [], created_at: "2026-01-01T00:00:00Z" },
      ctx,
      undefined,
    );
    expect(real.detail ?? "").not.toMatch(/No provider registered|does not know/);
  });

  test("doctor --install: an unknown tool lists the tools and a command to run", () => {
    const typo = stack(["doctor", "--ecosystem", "--install", "locu"], tmp());
    expect(typo.code).toBe(1);
    expect(typo.out).toContain(
      "'locu' is not a tool Stack installs; nothing was run. Did you mean locus? Use one of: phantom, locus, lexicon, ashlr-md, for example `stack doctor --ecosystem --install locus`.",
    );
    const far = stack(["doctor", "--ecosystem", "--install", "bogus"], tmp());
    expect(far.out).toContain(
      "'bogus' is not a tool Stack installs; nothing was run. Use one of: phantom, locus, lexicon, ashlr-md, for example `stack doctor --ecosystem --install phantom`.",
    );
    const bare = stack(["doctor", "--ecosystem", "--install", "--apply"], tmp());
    expect(bare.code).toBe(1);
    expect(bare.out).toContain(
      "--apply needs the tools to install, named one by one; nothing was run. Example: `stack doctor --ecosystem --install --apply phantom`.",
    );
  });

  /** stdout and stderr apart: the report must stay parseable while stderr explains. */
  function split(args: string[], cwd: string, path: string) {
    const r = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: path, HOME: cwd, NO_COLOR: "1", CI: "1", STACK_NO_UPDATE_CHECK: "1" },
      timeout: 30_000,
    });
    expect(r.stderr).not.toMatch(/^\s+at .+:\d+:\d+\)?$/m);
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  }

  test.each([
    ["fleet-delivery-lag: a missing fixture", undefined, "the --fixture file does not exist."],
    [
      "fleet-delivery-lag: a fixture that is not JSON",
      "not json",
      "the --fixture file could not be read as JSON.",
    ],
    [
      "fleet-delivery-lag: JSON of the wrong shape",
      "{}",
      'the --fixture JSON does not have the expected shape. Write it as {"latestDeployed":',
    ],
    [
      "fleet-delivery-lag: malformed commit records",
      '{"latestDeployed":{"version":"v1","commits":[]},"commits":[{"sha":"x"}]}',
      "1 commit record(s) are malformed and were left out of the counts.",
    ],
  ])("%s says why on stderr and keeps the JSON report", (_name, content, why) => {
    const dir = tmp();
    if (content !== undefined) writeFileSync(join(dir, "delivery.json"), content);
    const r = split(["fleet-delivery-lag", "--fixture", "delivery.json", "--json"], dir, tmp());
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`fleet-delivery-lag: ${why}`);
    // The reason never carries the path or the file's content.
    expect(r.stderr).not.toContain(dir);
    expect(JSON.parse(r.stdout).status).toBe(
      content?.startsWith('{"latest') ? "partial" : "unavailable",
    );
  });

  test.each([
    [["fleet-latency", "--json"], "locus"],
    [["fleet-lag", "--json"], "locus"],
    [["fleet-slo", "--json"], "locus"],
    [["fleet", "slo", "--json"], "locus"],
    [["fleet-stuck"], "locus"],
    [["fleet-reds"], "locus"],
    [["fleet", "--json"], "locus"],
    [["doctor", "--repos", "--json"], "gh"],
  ] as const)("%j with no GitHub access names the missing tool and the fix", (args, via) => {
    // An empty PATH: neither `locus` nor `gh` resolves, so every repository is unavailable.
    const r = split([...args], tmp(), tmp());
    expect(r.stderr).toContain(
      via === "locus"
        ? "GitHub data is unavailable for every repository: this report reaches GitHub through `locus exec -- gh`, and `locus` is not on PATH. Install it with `stack doctor --ecosystem --install --apply locus`, then retry."
        : "GitHub data is unavailable for every repository: the GitHub CLI (`gh`) is not on PATH. Install it from https://cli.github.com, sign in with `gh auth login`, then retry.",
    );
    // The report itself is unchanged and still one JSON document on stdout.
    expect(() => JSON.parse(r.stdout)).not.toThrow();
  });
});
