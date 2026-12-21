import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PhantomNotInstalledError,
  phantomInstallCommand,
  phantomInstallFix,
} from "@ashlr/stack-core/errors";
import { __resetPhantomCache } from "@ashlr/stack-core/phantom";
import { type Harness, setupFakePhantom } from "../../../core/src/__tests__/_harness.ts";
import { removeVaultSecrets, requirePhantom } from "../lib/phantom-preflight.ts";
import { tmpDirs } from "./_cli.ts";
import { prependPath, writePhantomShim } from "./_phantom-shim.ts";

/**
 * The Phantom guard every vault-touching command (`add`, `remove`, `sync`,
 * `env`, `swap`, `apply`, `scan`) runs first, and the helper `remove` and the
 * apply/init rollback use to delete vault entries. Command tests mock this
 * module out, so its own contract is pinned here:
 *
 * - With Phantom on PATH, `requirePhantom` returns and prints nothing.
 * - Without it, the command stops with exit 1 and an install hint; under
 *   `--json` that hint is the only thing on stdout, as one JSON object.
 * - `removeVaultSecrets` never throws and never claims a secret was deleted
 *   when Phantom kept it: it returns the kept names and tells the user the
 *   exact `phantom remove` command for each.
 */

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI colors
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

const tmp = tmpDirs();

let lines: string[];
let log: ReturnType<typeof spyOn>;
let previousPath: string | undefined;

beforeEach(() => {
  previousPath = process.env.PATH;
  lines = [];
  log = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
});

afterEach(() => {
  log.mockRestore();
  process.env.PATH = previousPath;
  __resetPhantomCache();
});

const output = () => plain(lines.join("\n"));

/** A phantom that removes every name except `KEEP_*` ones, recording each call. */
function selectivePhantom(): { calls: () => string[] } {
  const bin = tmp("stack-preflight-bin-");
  const log = join(bin, "calls");
  writePhantomShim(
    bin,
    `#!/bin/sh
echo "$*" >> '${log}'
case "$1" in
  --version) echo "phantom fixture 0.0.1";;
  remove) case "$2" in KEEP_*) exit 1;; *) exit 0;; esac;;
  *) exit 0;;
esac
`,
  );
  process.env.PATH = prependPath(bin);
  __resetPhantomCache();
  return {
    calls: () =>
      (existsSync(log) ? readFileSync(log, "utf8") : "")
        .trim()
        .split("\n")
        .filter((l) => l.startsWith("remove")),
  };
}

describe("requirePhantom", () => {
  let h: Harness | undefined;
  afterEach(() => {
    h?.cleanup();
    h = undefined;
  });

  test("returns and prints nothing when Phantom is installed", async () => {
    h = setupFakePhantom();
    await requirePhantom();
    await requirePhantom({ json: true });
    expect(lines).toEqual([]);
  });

  // The missing path calls process.exit, so it runs in a child with a PATH
  // that has no `phantom` on it.
  function runMissing(json: boolean) {
    const empty = tmp("stack-preflight-nophantom-");
    const moduleUrl = new URL("../lib/phantom-preflight.ts", import.meta.url).href;
    return spawnSync(
      process.execPath,
      [
        "--eval",
        `const { requirePhantom } = await import(${JSON.stringify(moduleUrl)});
         await requirePhantom({ json: ${json} });
         console.log("UNREACHABLE: the command kept running");`,
      ],
      {
        cwd: empty,
        encoding: "utf8",
        env: {
          PATH: empty,
          HOME: empty,
          NO_COLOR: "1",
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        },
        timeout: 20_000,
      },
    );
  }

  test("without Phantom, --json prints one JSON error object and exits 1", () => {
    const r = runMissing(true);
    expect(r.status).toBe(1);
    expect(r.stdout).not.toContain("UNREACHABLE");
    const stdoutLines = r.stdout.trim().split("\n");
    expect(stdoutLines).toHaveLength(1);
    const parsed = JSON.parse(stdoutLines[0] ?? "") as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(["error", "schema"]);
    // The same sentence every other surface uses, with this platform's command.
    expect(parsed.error).toBe(new PhantomNotInstalledError().message);
    expect(parsed.error).toContain(`${phantomInstallFix()}, then retry.`);
  }, 25_000);

  test("without Phantom, a human run prints the install hint and exits 1", () => {
    const r = runMissing(false);
    expect(r.status).toBe(1);
    expect(r.stdout).not.toContain("UNREACHABLE");
    const out = plain(r.stdout);
    // The same sentence as `--json` and every other surface: what, why, the command.
    expect(out).toContain(new PhantomNotInstalledError().message);
    expect(out).toContain(phantomInstallCommand() ?? phantomInstallFix());
    expect(out).toContain("then retry.");
    // Human output, not a JSON envelope.
    expect(out.trim().startsWith("{")).toBe(false);
  }, 25_000);
});

describe("removeVaultSecrets", () => {
  test("headless Phantom keeps every secret: all are returned and listed with the command to run", async () => {
    // The shared fake follows Phantom >= 0.7.3: `remove` refuses without a terminal.
    const h = setupFakePhantom({ SUPABASE_URL: "u", SUPABASE_ANON_KEY: "k" });
    try {
      const kept = await removeVaultSecrets(["SUPABASE_URL", "SUPABASE_ANON_KEY"], {
        interactive: false,
      });
      expect(kept).toEqual(["SUPABASE_URL", "SUPABASE_ANON_KEY"]);
      const out = output();
      expect(out).toContain("Phantom kept 2 secret(s)");
      expect(out).toContain("phantom remove SUPABASE_URL");
      expect(out).toContain("phantom remove SUPABASE_ANON_KEY");
      // Nothing was claimed deleted, and the vault still holds both.
      expect(JSON.parse(readFileSync(h.vaultPath, "utf8"))).toEqual({
        SUPABASE_URL: "u",
        SUPABASE_ANON_KEY: "k",
      });
    } finally {
      h.cleanup();
    }
  });

  test("returns only the names Phantom kept, in input order, after trying every one", async () => {
    const phantom = selectivePhantom();
    const kept = await removeVaultSecrets(["A_KEY", "KEEP_B", "C_KEY", "KEEP_D"], {
      interactive: false,
    });
    expect(kept).toEqual(["KEEP_B", "KEEP_D"]);
    // One failure does not stop the loop.
    expect(phantom.calls()).toEqual([
      "remove A_KEY",
      "remove KEEP_B",
      "remove C_KEY",
      "remove KEEP_D",
    ]);
    const out = output();
    expect(out).toContain("Phantom kept 2 secret(s)");
    expect(out).toContain("phantom remove KEEP_B");
    expect(out).not.toContain("phantom remove A_KEY");
  });

  test("prints nothing when every secret is removed", async () => {
    selectivePhantom();
    expect(await removeVaultSecrets(["A_KEY", "B_KEY"], { interactive: false })).toEqual([]);
    expect(lines).toEqual([]);
  });

  test("quiet returns the kept names without printing them", async () => {
    selectivePhantom();
    expect(await removeVaultSecrets(["KEEP_X"], { interactive: false, quiet: true })).toEqual([
      "KEEP_X",
    ]);
    expect(lines).toEqual([]);
  });

  test("an empty list does nothing and never spawns Phantom", async () => {
    const phantom = selectivePhantom();
    expect(await removeVaultSecrets([], { interactive: false })).toEqual([]);
    expect(lines).toEqual([]);
    expect(phantom.calls()).toEqual([]);
  });

  test("never throws when Phantom is missing: every name is reported as kept", async () => {
    const empty = tmp("stack-preflight-nophantom-");
    process.env.PATH = join(empty, "bin-that-does-not-exist");
    __resetPhantomCache();
    const kept = await removeVaultSecrets(["OPENAI_API_KEY"], { interactive: false });
    expect(kept).toEqual(["OPENAI_API_KEY"]);
    expect(output()).toContain("phantom remove OPENAI_API_KEY");
  });
});
