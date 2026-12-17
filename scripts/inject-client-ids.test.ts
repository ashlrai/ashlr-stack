/**
 * Contract tests for the release step that stamps Ashlr's public OAuth client
 * IDs into packages/core/src/env.ts, and for the resolver providers read them
 * through. A release that silently ships without the IDs drops `stack login
 * github` / `stack add supabase` back to PAT paste for every user.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { OAUTH_DEFAULTS, resolveOAuthClientId } from "../packages/core/src/env.ts";

const root = resolve(import.meta.dir, "..");
const script = join(root, "scripts", "inject-client-ids.mjs");
const envSource = join(root, "packages", "core", "src", "env.ts");

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A copy of the script and env.ts in the layout the script expects. */
function sandbox(envTs = readFileSync(envSource, "utf8")) {
  const dir = mkdtempSync(join(tmpdir(), "inject-client-ids-"));
  temps.push(dir);
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "packages", "core", "src"), { recursive: true });
  copyFileSync(script, join(dir, "scripts", "inject-client-ids.mjs"));
  const envFile = join(dir, "packages", "core", "src", "env.ts");
  writeFileSync(envFile, envTs);
  const run = (vars: Record<string, string>) =>
    spawnSync("node", [join(dir, "scripts", "inject-client-ids.mjs")], {
      encoding: "utf8",
      // Only what the test passes: never inherit real OAUTH_* values.
      env: { PATH: process.env.PATH ?? "", ...vars },
    });
  return { envFile, run, read: () => readFileSync(envFile, "utf8") };
}

describe("OAuth client id resolution", () => {
  test("the committed env.ts ships no client ids", () => {
    // IDs only exist in the published tarball; the repo copy stays empty.
    expect(OAUTH_DEFAULTS).toEqual({ supabase: "", github: "" });
    expect(resolveOAuthClientId("github")).toBeUndefined();
    expect(resolveOAuthClientId("supabase")).toBeUndefined();
  });

  test("a runtime override wins over the shipped default", () => {
    expect(resolveOAuthClientId("github", "Iv1.override")).toBe("Iv1.override");
  });
});

describe("scripts/inject-client-ids.mjs", () => {
  test("without OAUTH_* vars it is a no-op", () => {
    const box = sandbox();
    const before = box.read();
    const run = box.run({});
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("nothing to inject");
    expect(box.read()).toBe(before);
  });

  test("stamps both ids, and providers then resolve them by default", async () => {
    const box = sandbox();
    const run = box.run({
      OAUTH_SUPABASE_CLIENT_ID: "sb-client_1.2~x",
      OAUTH_GITHUB_CLIENT_ID: "Iv1.abc123",
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("(2 values)");
    const stamped = await import(pathToFileURL(box.envFile).href);
    expect(stamped.OAUTH_DEFAULTS).toEqual({ supabase: "sb-client_1.2~x", github: "Iv1.abc123" });
    expect(stamped.resolveOAuthClientId("github")).toBe("Iv1.abc123");
    expect(stamped.resolveOAuthClientId("supabase")).toBe("sb-client_1.2~x");
    // A runtime override still wins over the stamped default.
    expect(stamped.resolveOAuthClientId("github", "Iv1.mine")).toBe("Iv1.mine");
  });

  test("stamps only the ids that are provided", async () => {
    const box = sandbox();
    expect(box.run({ OAUTH_GITHUB_CLIENT_ID: "Iv1.only" }).status).toBe(0);
    const stamped = await import(pathToFileURL(box.envFile).href);
    expect(stamped.OAUTH_DEFAULTS).toEqual({ supabase: "", github: "Iv1.only" });
  });

  test("refuses a value that could break out of the string literal", () => {
    const box = sandbox();
    const before = box.read();
    for (const value of ['x", evil: "1', "a b", "$&", "id\nnext"]) {
      const run = box.run({ OAUTH_GITHUB_CLIENT_ID: value });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("refusing to inject");
      expect(run.stderr).not.toContain(value);
      expect(box.read()).toBe(before);
    }
  });

  test("fails the release when a provided id has no slot in env.ts", () => {
    // A renamed key must not ship a tarball that silently lacks the id.
    const box = sandbox('export const OAUTH_DEFAULTS = {\n  supabase: "",\n  gh: "",\n} as const;\n');
    const before = box.read();
    const run = box.run({ OAUTH_SUPABASE_CLIENT_ID: "sb", OAUTH_GITHUB_CLIENT_ID: "Iv1.x" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('"github:"');
    expect(box.read()).toBe(before);
  });

  test("fails when env.ts cannot be read", () => {
    const box = sandbox();
    rmSync(box.envFile);
    const run = box.run({ OAUTH_GITHUB_CLIENT_ID: "Iv1.x" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("couldn't read");
  });
});
