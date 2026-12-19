import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prependPath, writeShimmedExecutable } from "../../../core/src/__tests__/_harness.ts";
import { openBrowser, openerFor } from "../../../core/src/browser.ts";
import { CLI_ENTRY } from "./_cli.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stack-open-"));
  writeFileSync(
    join(dir, ".stack.toml"),
    `[stack]\nversion = "1"\n\n[services.vercel]\nprovider = "vercel"\nresource_id = "prj_test"\nsecrets = ["VERCEL_TOKEN"]\n\n[services.web]\nprovider = "vercel"\nresource_id = "prj_alias"\nsecrets = ["VERCEL_TOKEN"]\n\n[services.ghost]\nprovider = "not-a-provider"\nsecrets = []\n\n[[environments]]\nname = "dev"\ndefault = true\n`,
  );
  writeFileSync(join(dir, ".stack.local.toml"), `[stack]\nproject_id = "stk_test01"\n`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Run `stack open <service>` with only `pathDir` (or nothing) on PATH. */
function open(service: string, pathDir?: string) {
  // An empty directory, not an empty string: spawn falls back to the system
  // default search path for "", and CI runners do have xdg-open there.
  const emptyBin = join(dir, "empty-bin");
  mkdirSync(emptyBin, { recursive: true });
  const result = spawnSync(process.execPath, [CLI_ENTRY, "open", service], {
    encoding: "utf8",
    cwd: dir,
    env: {
      ...process.env,
      PATH: pathDir ? prependPath(pathDir, emptyBin) : emptyBin,
      HOME: dir,
      NO_COLOR: "1",
      CI: "1",
      STACK_TELEMETRY: "0",
      STACK_NO_UPDATE_CHECK: "1",
    },
    timeout: 20_000,
  });
  const out = `${result.stdout}${result.stderr}`;
  expect(out).not.toMatch(/\n\s+at /);
  return { code: result.status, stdout: result.stdout, out };
}

describe("stack open", () => {
  test("a service named differently from its provider opens that provider's dashboard", () => {
    // `[services.web]` with `provider = "vercel"`: the entry names the provider.
    const r = open("web");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("https://vercel.com/dashboard/prj_alias");
    expect(r.out).not.toContain("No provider registered");
  });

  test("a service that is not in the stack: exit 1, naming the ones that are", () => {
    const r = open("supabase");
    expect(r.code).toBe(1);
    expect(r.out).toContain("supabase");
    expect(r.out).toContain("vercel");
    expect(r.out).not.toContain("https://");
  });

  test("a service whose provider Stack does not know: exit 1 and where to look", () => {
    const r = open("ghost");
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      'Service "ghost" in .stack.toml uses provider "not-a-provider", which Stack does not know. Set `provider` under [services.ghost] to a name from `stack providers`, or drop the entry with `stack remove ghost`.',
    );
  });

  test("outside a project: exit 1 and the command that fixes it", () => {
    rmSync(join(dir, ".stack.toml"));
    const r = open("vercel");
    expect(r.code).toBe(1);
    expect(r.out).toContain("Run `stack init` first.");
  });

  test.skipIf(process.platform === "win32")(
    "hands the dashboard URL to the platform opener as one argument",
    () => {
      const bin = join(dir, "bin");
      mkdirSync(bin);
      const seen = join(dir, "opened");
      const script = `#!/bin/sh\nprintf '%s\\n' "$#" "$1" > "${seen}"\n`;
      for (const name of ["open", "xdg-open"]) writeShimmedExecutable(bin, name, script);
      // The opener is /bin/sh based, so keep the system dirs behind the shims.
      const r = open("vercel", prependPath(bin, "/usr/bin:/bin"));
      expect(r.code).toBe(0);
      expect(r.out).toContain("Opening https://vercel.com/dashboard/prj_test");
      // Detached: give the opener a moment to write its record.
      const deadline = Date.now() + 5_000;
      while (!existsSync(seen) && Date.now() < deadline) Bun.sleepSync(25);
      expect(readFileSync(seen, "utf8")).toBe("1\nhttps://vercel.com/dashboard/prj_test\n");
    },
  );

  test("prints the URL to open by hand when no opener is on PATH", () => {
    // PATH is an empty directory, so xdg-open/open cannot be found. An empty
    // PATH string is not enough: spawn then falls back to the system default
    // search path, where CI runners do have xdg-open.
    const emptyBin = join(dir, "empty-bin");
    mkdirSync(emptyBin);
    const result = spawnSync(process.execPath, [CLI_ENTRY, "open", "vercel"], {
      encoding: "utf8",
      cwd: dir,
      env: { ...process.env, PATH: emptyBin, NO_COLOR: "1", CI: "1", STACK_TELEMETRY: "0" },
    });
    const out = `${result.stdout}${result.stderr}`;
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("https://vercel.com/");
    expect(result.stdout).toContain("open it");
    expect(out).not.toContain("Executable not found");
    expect(out).not.toMatch(/\n\s+at /);
  });

  test("uses a real program on Windows, not the cmd builtin `start`", () => {
    const [cmd, args] = openerFor("win32", "https://example.com/?a=1&b=2");
    expect(cmd).not.toBe("start");
    expect(args).toContain("https://example.com/?a=1&b=2");
    expect(openerFor("darwin", "https://x.test")).toEqual(["open", ["https://x.test"]]);
    expect(openerFor("linux", "https://x.test")).toEqual(["xdg-open", ["https://x.test"]]);
  });

  test("openBrowser resolves false, never throws, when the opener cannot start", async () => {
    const saved = process.env.PATH;
    process.env.PATH = join(dir, "no-such-bin");
    try {
      expect(await openBrowser("https://x.test")).toBe(false);
    } finally {
      process.env.PATH = saved;
    }
  });
});
