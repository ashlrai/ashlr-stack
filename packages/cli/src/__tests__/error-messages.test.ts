import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { takeDebugFlag } from "../lib/run-cli.ts";
import { formatDebugStack, isDebugEnv } from "../ui.ts";
import { prependPath, writePhantomShim } from "./_phantom-shim.ts";

/**
 * The errors users hit most must say what happened and the exact command that
 * fixes it, on one screen and without a stack trace. Each case runs the real
 * CLI in a throwaway project.
 */

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "index.ts");

const created: string[] = [];
afterEach(() => {
  while (created.length > 0) rmSync(created.pop() as string, { recursive: true, force: true });
});

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "stack-errmsg-"));
  created.push(dir);
  return dir;
}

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
    const r = stack(["add", "vercel", "--use", "", "--dry-run"], project());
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

  test("invalid .stack.toml and .stack.local.toml name the file, location, and fix command", () => {
    const dir = tmp();
    writeFileSync(join(dir, ".stack.toml"), "broken = [unterminated\n");
    const shape = stack(["list"], dir);
    expect(shape.code).toBe(1);
    expect(shape.out).toContain("Could not parse .stack.toml at");
    expect(shape.out).toContain("line 1");
    expect(shape.out).toContain("`stack init --force`");

    const localDir = tmp();
    writeFileSync(join(localDir, ".stack.toml"), '[stack]\nversion = "1"\n');
    writeFileSync(join(localDir, ".stack.local.toml"), "bad = [unterminated\n");
    const local = stack(["list"], localDir);
    expect(local.code).toBe(1);
    expect(local.out).toContain("Could not parse .stack.local.toml at");
    expect(local.out).toContain("local-only file");
    expect(local.out).toContain("`stack doctor`");
  });

  test("init: existing .stack.toml explains why and names stack list and stack init --force", () => {
    const dir = project();
    const r = stack(["init", "--noInteractive"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("will not overwrite it without --force");
    expect(r.out).toContain("`stack list`");
    expect(r.out).toContain("`stack init --force`");

    const withTpl = stack(["init", "--template", "nextjs-supabase-posthog"], dir);
    expect(withTpl.code).toBe(1);
    expect(withTpl.out).toContain("`stack init --template nextjs-supabase-posthog --force`");
  });

  test("init and templates apply: unknown template suggests closest match and exact command", () => {
    const dir = tmp();
    const initTypo = stack(["init", "--template", "nextjs-supabase-postho"], dir);
    expect(initTypo.code).toBe(1);
    expect(initTypo.out).toContain("Unknown template: nextjs-supabase-postho");
    expect(initTypo.out).toContain("Did you mean nextjs-supabase-posthog?");
    expect(initTypo.out).toContain("`stack init --template nextjs-supabase-posthog`");

    const tplTypo = stack(["templates", "apply", "nextjs-supabase-postho"], dir);
    expect(tplTypo.code).toBe(1);
    expect(tplTypo.out).toContain("Did you mean nextjs-supabase-posthog?");
    expect(tplTypo.out).toContain("`stack templates apply nextjs-supabase-posthog`");
  });

  test("add: missing service (non-TTY) and unknown provider give actionable next steps", () => {
    const dir = project();
    const missing = stack(["add"], dir);
    expect(missing.code).toBe(1);
    expect(missing.out).toContain("interactive picker requires a terminal");
    expect(missing.out).toContain("`stack add supabase`");
    expect(missing.out).toContain("`stack providers`");

    const unknown = stack(["add", "zzzzzzzz"], dir);
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain('Unknown provider "zzzzzzzz" is not in the Stack catalog');
    expect(unknown.out).toContain("`stack add <provider>`");
  });

  test("info: unknown service lists configured services and suggests close typos", () => {
    const dir = project(
      '\n[services.supabase]\nprovider = "supabase"\nsecrets = ["SUPABASE_URL"]\n',
    );
    const typo = stack(["info", "supabse"], dir);
    expect(typo.code).toBe(1);
    expect(typo.out).toContain("Did you mean supabase?");
    expect(typo.out).toContain("`stack info supabase`");
    expect(typo.out).toContain("Configured services: supabase.");

    const jsonTypo = stack(["info", "supabse", "--json"], dir);
    expect(jsonTypo.code).toBe(1);
    expect(JSON.parse(jsonTypo.out).error).toContain("`stack info supabase`");
  });

  test("remove: missing service names stack list and exact remove commands", () => {
    const dir = project();
    const human = stack(["remove"], dir);
    expect(human.code).toBe(1);
    expect(human.out).toContain("Missing service name: Stack needs to know which service");
    expect(human.out).toContain("`stack list`");
    expect(human.out).toContain("`stack remove <service>`");
    expect(human.out).toContain("`stack remove --all-orphans`");

    const json = stack(["remove", "--json"], dir);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.out).error).toContain("`stack remove <service>`");
  });

  test("login: unknown provider suggests closest provider with exact stack login command", () => {
    const dir = tmp();
    const typo = stack(["login", "opnai"], dir);
    expect(typo.code).toBe(1);
    expect(typo.out).toContain('Unknown provider "opnai"');
    expect(typo.out).toContain("Did you mean openai?");
    expect(typo.out).toContain("`stack login openai`");

    const unknown = stack(["login", "zzzzzzzz"], dir);
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain("`stack providers`");
    expect(unknown.out).toContain("`stack login <provider>`");
  });

  test("swap: unknown provider, category mismatch, and unconfigured source give exact commands", () => {
    const dir = project('\n[services.clerk]\nprovider = "clerk"\nsecrets = []\n');

    const typo = stack(["swap", "clerkk", "auth0", "--dry-run"], dir);
    expect(typo.code).toBe(1);
    expect(typo.out).toContain("Did you mean clerk?");
    expect(typo.out).toContain("`stack swap clerk auth0`");

    const mismatch = stack(["swap", "clerk", "resend", "--dry-run"], dir);
    expect(mismatch.code).toBe(1);
    expect(mismatch.out).toContain("must be in the same category");
    expect(mismatch.out).toContain("`stack providers --category auth`");

    const notAdded = stack(["swap", "auth0", "clerk", "--dry-run"], dir);
    expect(notAdded.code).toBe(1);
    expect(notAdded.out).toContain("Configured services: clerk.");
    expect(notAdded.out).toContain("`stack add clerk`");
  });

  test("sync: unsupported platform suggests closest supported platform", () => {
    const r = stack(["sync", "--platform", "vercl"], tmp());
    expect(r.code).toBe(1);
    expect(r.out).toContain('Unsupported platform "vercl"');
    expect(r.out).toContain("Did you mean vercel?");
    expect(r.out).toContain("`stack sync --platform vercel`");
  });

  test("doctor: failing services are named with fix and inspect commands, and --repos misuse gives usage", () => {
    const dir = project('\n[services.unregistered]\nprovider = "unregistered"\nsecrets = []\n');
    const failed = stack(["doctor"], dir, { PATH: prependPath(phantomBin()) });
    expect(failed.code).toBe(1);
    expect(failed.out).toContain("One or more services failed.");
    expect(failed.out).toContain("Failing: unregistered.");
    expect(failed.out).toContain("`stack doctor --fix`");
    expect(failed.out).toContain("`stack info unregistered`");

    const repos = stack(["doctor", "--repos", "--fix"], dir);
    expect(repos.code).toBe(1);
    expect(repos.out).toContain("`stack doctor --repos`");
    expect(repos.out).toContain("`stack doctor --repos --json`");
  });

  test("env --json without Phantom includes install command", () => {
    const dir = project();
    const emptyBin = join(tmp(), "empty-bin");
    mkdirSync(emptyBin);
    for (const args of [
      ["env", "show", "--json"],
      ["env", "diff", "--json"],
    ]) {
      const r = stack(args, dir, { PATH: emptyBin });
      expect(r.code).toBe(1);
      const parsed = JSON.parse(r.out) as { error: string };
      expect(parsed.error).toContain("Phantom Secrets is not installed");
      expect(parsed.error).toContain("`brew install ashlrai/phantom/phantom`");
    }
  });

  test("apply: missing recipes and non-TTY picker give exact commands", () => {
    const dir = project();
    const none = stack(["apply"], dir);
    expect(none.code).toBe(1);
    expect(none.out).toContain("No recipes in .stack/recipes");
    expect(none.out).toContain('`stack recommend "<what you are building>" --save`');

    mkdirSync(join(dir, ".stack", "recipes"), { recursive: true });
    writeFileSync(
      join(dir, ".stack", "recipes", "starter.toml"),
      'id = "starter"\nquery = "demo"\ncreatedAt = "2026-01-01T00:00:00Z"\nproviders = []\n',
    );
    const picker = stack(["apply"], dir);
    expect(picker.code).toBe(1);
    expect(picker.out).toContain("interactive picker requires a terminal");
    expect(picker.out).toContain("`stack apply starter`");
  });

  test("scan, exec, import, projects, completion, onboard, providers, recommend, clone errors are actionable", () => {
    const dir = project();

    const scanPath = stack(["scan", "--path", "missing-dir"], dir);
    expect(scanPath.code).toBe(1);
    expect(scanPath.out).toContain("`stack scan --path <dir>`");

    const scanConf = stack(["scan", "--confidence", "hgih"], dir);
    expect(scanConf.code).toBe(1);
    expect(scanConf.out).toContain("Did you mean high?");
    expect(scanConf.out).toContain("`stack scan --confidence high`");

    const execBare = stack(["exec"], tmp());
    expect(execBare.code).toBe(1);
    expect(execBare.out).toContain("`stack exec -- npm run dev`");

    const execNoConfig = stack(["exec", "--", "true"], tmp());
    expect(execNoConfig.code).toBe(1);
    expect(execNoConfig.out).toContain("`stack init`");

    const execAs = stack(["exec", "--as", "prod", "true"], dir);
    expect(execAs.code).toBe(1);
    expect(execAs.out).toContain("`stack exec --as prod -- npm run dev`");

    const importJsonMissing = stack(["import", "--json", "--from", "nope.env"], dir);
    expect(importJsonMissing.code).toBe(1);
    expect(JSON.parse(importJsonMissing.out).error).toContain("`stack import --from .env.local`");

    const projWhere = stack(["projects", "where", "ghost"], dir);
    expect(projWhere.code).toBe(1);
    expect(projWhere.out).toContain("`stack projects list`");
    expect(projWhere.out).toContain("`stack projects register`");

    const comp = stack(["completion", "tcsh"], dir);
    expect(comp.code).toBe(1);
    expect(comp.out).toContain("`stack completion zsh`");

    const onboardClient = stack(["onboard", "--home", dir, "--client", "claud"], dir);
    expect(onboardClient.code).toBe(1);
    expect(onboardClient.out).toContain("Did you mean claude?");
    expect(onboardClient.out).toContain("`stack onboard --client claude`");

    const onboardUndo = stack(["onboard", "--home", dir, "--undo"], dir);
    expect(onboardUndo.code).toBe(1);
    expect(onboardUndo.out).toContain("`stack onboard --apply`");
    expect(onboardUndo.out).toContain("`stack onboard`");

    const provCat = stack(["providers", "--category", "databse"], dir);
    expect(provCat.code).toBe(1);
    expect(provCat.out).toContain("Did you mean database?");
    expect(provCat.out).toContain("`stack providers --category database`");

    const recCat = stack(["recommend", "postgres", "--category", "databse"], dir);
    expect(recCat.code).toBe(1);
    expect(recCat.out).toContain("Did you mean Database?");
    expect(recCat.out).toContain('`stack recommend "postgres" --category Database`');

    const recK = stack(["recommend", "postgres", "--k", "0"], dir);
    expect(recK.code).toBe(1);
    expect(recK.out).toContain('`stack recommend "postgres" --k 6`');

    const cloneBadTarget = stack(["clone", "https://github.com/owner/repo", "../escape"], dir);
    expect(cloneBadTarget.code).toBe(1);
    expect(cloneBadTarget.out).toContain('cannot start with "-" or contain ".."');
    expect(cloneBadTarget.out).toContain("`stack clone https://github.com/owner/repo my-app`");
  }, 60_000);
});

describe("--debug", () => {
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

  test("outroError commands (login, add) suppress stacks by default and print them under --debug", () => {
    const dir = tmp();
    for (const args of [
      ["login", "bogus"],
      ["add", "bogus"],
    ]) {
      const plain = stack(args, dir);
      expect(plain.code).toBe(1);

      const dbg = spawnSync(process.execPath, [CLI_ENTRY, ...args, "--debug"], {
        cwd: dir,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "",
          HOME: dir,
          NO_COLOR: "1",
          CI: "1",
          STACK_TELEMETRY: "0",
        },
      });
      expect(dbg.status).toBe(1);
      expect(dbg.stderr).toMatch(/^\s+at /m);
    }
  });

  test("--debug prints nested cause stack on invalid .stack.toml", () => {
    const dir = tmp();
    writeFileSync(join(dir, ".stack.toml"), "broken = [unterminated\n");
    const dbg = spawnSync(process.execPath, [CLI_ENTRY, "list", "--debug"], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: dir, NO_COLOR: "1", STACK_TELEMETRY: "0" },
    });
    expect(dbg.status).toBe(1);
    expect(dbg.stderr).toContain("Could not parse .stack.toml");
    expect(dbg.stderr).toContain("Caused by:");
    expect(dbg.stderr).toMatch(/^\s+at /m);
  });

  test("STACK_DEBUG=0 and STACK_DEBUG=false keep stack traces disabled", () => {
    const dir = tmp();
    for (const val of ["0", "false", "off", "no", ""]) {
      expect(isDebugEnv(val)).toBe(false);
    }
    expect(isDebugEnv("1")).toBe(true);
    expect(isDebugEnv("true")).toBe(true);

    const r = stack(["list"], dir, { STACK_DEBUG: "0" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("Run `stack init` first.");
  });

  test("formatDebugStack includes cause chains and guards against circular causes", () => {
    const root = new Error("root");
    const outer = new Error("outer", { cause: root });
    const formatted = formatDebugStack(outer);
    expect(formatted).toContain("Error: outer");
    expect(formatted).toContain("Caused by: Error: root");

    const loopA = new Error("a");
    const loopB = new Error("b", { cause: loopA });
    (loopA as { cause?: unknown }).cause = loopB;
    expect(formatDebugStack(loopA)).toContain("Caused by: Error: b");
    expect(formatDebugStack("not an error")).toBeUndefined();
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
