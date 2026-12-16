import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { provisionProviders, rollbackProviders } from "../lib/provision-loop.ts";

/**
 * Behavior of the shared apply/init provisioning loop: a dry run touches
 * nothing, a failing provider is reported (not thrown) so the others still
 * run, and rollback with nothing to undo is a no-op.
 */

const TOML = `[stack]\nversion = "1"\n\n[services.openai]\nprovider = "openai"\nsecrets = ["OPENAI_API_KEY"]\n`;
let dir: string;
let prevCwd: string;
let out: string[];
let log: ReturnType<typeof spyOn>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stack-provision-loop-"));
  writeFileSync(join(dir, ".stack.toml"), TOML);
  prevCwd = process.cwd();
  process.chdir(dir);
  out = [];
  log = spyOn(console, "log").mockImplementation((...a: unknown[]) => {
    out.push(a.map(String).join(" "));
  });
});

afterEach(() => {
  log.mockRestore();
  process.chdir(prevCwd);
  rmSync(dir, { recursive: true, force: true });
});

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI colors
const text = () => out.join("\n").replace(/\x1b\[[0-9;]*m/g, "");

describe("provisionProviders", () => {
  it("dry run lists every target in order and provisions nothing", async () => {
    const result = await provisionProviders([{ name: "supabase" }, { name: "openai" }], {
      rollback: true,
      dryRun: true,
    });
    expect(result).toEqual({ succeeded: [], failures: [] });
    const t = text();
    expect(t).toContain("would provision");
    expect(t.indexOf("supabase")).toBeGreaterThan(-1);
    expect(t.indexOf("supabase")).toBeLessThan(t.indexOf("openai"));
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toBe(TOML);
  });

  it("reports an unknown provider as a failure and keeps going", async () => {
    const result = await provisionProviders([{ name: "no-such-a" }, { name: "no-such-b" }], {
      rollback: true,
    });
    expect(result.succeeded).toEqual([]);
    expect(result.failures.map((f) => f.name)).toEqual(["no-such-a", "no-such-b"]);
    for (const f of result.failures) expect(f.message.length).toBeGreaterThan(0);
    // Nothing succeeded, so there is nothing to roll back: the config is untouched.
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toBe(TOML);
    expect(text()).not.toContain("rolling back");
  });
});

describe("rollbackProviders", () => {
  it("does nothing for an empty list", async () => {
    await rollbackProviders([]);
    expect(out).toEqual([]);
  });

  it("ignores names that are not in the config and keeps the rest", async () => {
    await rollbackProviders(["never-added"]);
    expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toContain("[services.openai]");
  });
});
