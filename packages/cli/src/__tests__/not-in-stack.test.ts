import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { notInStackMessage } from "../lib/not-in-stack.ts";
import { CLI_ENTRY, tmpDirs } from "./_cli.ts";

/**
 * `stack remove <name>` and `stack open <name>` for a name that is not in
 * .stack.toml exit 1 and say what is configured, so an agent can retry with
 * a real name. `stack projects remove` only claims success when it removed
 * a registry entry.
 */

const newTmp = tmpDirs();

const tmp = () => newTmp("stack-not-in-stack-");

function run(args: string[], cwd: string, registry: string) {
  const r = spawnSync("bun", [CLI_ENTRY, ...args], {
    encoding: "utf8",
    cwd,
    env: { ...process.env, NO_COLOR: "1", CI: "1", STACK_REGISTRY_DIR: registry },
  });
  return { out: `${r.stdout ?? ""}${r.stderr ?? ""}`, code: r.status ?? 0 };
}

function project(services: string[]): string {
  const d = tmp();
  const lines = ["[stack]", 'version = "1"', ""];
  for (const s of services) lines.push(`[services.${s}]`, `provider = "${s}"`, "secrets = []", "");
  writeFileSync(join(d, ".stack.toml"), lines.join("\n"));
  return d;
}

describe("notInStackMessage", () => {
  it("lists the configured services, sorted", () => {
    expect(notInStackMessage("nosuch", ["resend", "openai"])).toBe(
      "nosuch is not in this stack. Configured services: openai, resend.",
    );
  });

  it("suggests a case-insensitive match", () => {
    expect(notInStackMessage("OpenAI", ["openai"])).toContain("Did you mean openai?");
  });

  it("suggests the configured service a typo meant", () => {
    expect(notInStackMessage("supabse", ["openai", "supabase"])).toBe(
      "supabse is not in this stack. Did you mean supabase? Configured services: openai, supabase.",
    );
  });

  it("points a provider name at the renamed service that uses it", () => {
    // `[services.db]` with `provider = "supabase"`: `supabase` is not a
    // service name, but the caller plainly means db.
    const services = { db: { provider: "supabase" }, openai: { provider: "openai" } };
    expect(notInStackMessage("supabase", services)).toBe(
      "supabase is not in this stack. Did you mean db? It uses provider supabase. Configured services: db, openai.",
    );
    // Without a provider match the table behaves like the name list.
    expect(notInStackMessage("nosuch", services)).toBe(
      "nosuch is not in this stack. Configured services: db, openai.",
    );
  });

  it("points at stack add when nothing is configured", () => {
    expect(notInStackMessage("openai", [])).toContain("no services yet");
    expect(notInStackMessage("openai", [])).toContain("stack add <provider>");
  });
});

describe("unknown service names", () => {
  for (const cmd of ["remove", "open"]) {
    it(`stack ${cmd} reports a missing stack and exits 1`, () => {
      const dir = tmp();
      const { out, code } = run([cmd, "nosuch"], dir, tmp());
      expect(code).toBe(1);
      expect(out).toContain(`No .stack.toml at ${join(realpathSync(dir), ".stack.toml")}.`);
      expect(out).toContain("Run `stack init` first.");
      expect(readdirSync(dir)).toEqual([]);
    });

    it(`stack ${cmd} names the configured services and exits 1`, () => {
      const dir = project(["openai"]);
      const { out, code } = run([cmd, "nosuch"], dir, tmp());
      expect(code).toBe(1);
      expect(out).toContain("nosuch is not in this stack. Configured services: openai.");
    });
  }
});

describe("a provider name for a renamed service", () => {
  /** A stack whose supabase service is called `db`. */
  function renamedProject(): string {
    const d = tmp();
    writeFileSync(
      join(d, ".stack.toml"),
      '[stack]\nversion = "1"\n\n[services.db]\nprovider = "supabase"\nresource_id = "proj_db"\nsecrets = []\n',
    );
    return d;
  }
  const HINT = "supabase is not in this stack. Did you mean db? It uses provider supabase.";

  for (const args of [["remove"], ["remove", "--json"], ["open"], ["info"], ["info", "--json"]]) {
    it(`stack ${args.join(" ")} supabase names db, exits 1 and changes nothing`, () => {
      const dir = renamedProject();
      const before = readFileSync(join(dir, ".stack.toml"), "utf8");
      const { out, code } = run([args[0], "supabase", ...args.slice(1)], dir, tmp());
      expect(code).toBe(1);
      expect(out).toContain(HINT);
      // `remove` resolves names only; a provider name never deletes a service.
      expect(readFileSync(join(dir, ".stack.toml"), "utf8")).toBe(before);
    });
  }
});

describe("stack projects remove", () => {
  it("exits 1 for a path that is not registered", () => {
    const registry = tmp();
    const { out, code } = run(["projects", "remove", join(tmp(), "nowhere")], tmp(), registry);
    expect(code).toBe(1);
    expect(out).toContain("No registered project matches");
    expect(out).not.toContain("Removed");
  });

  it("removes a project given as a relative path", () => {
    const registry = tmp();
    const dir = project([]);
    expect(run(["projects", "register"], dir, registry).code).toBe(0);
    const removed = run(["projects", "remove", "."], dir, registry);
    expect(removed.code).toBe(0);
    expect(removed.out).toContain("Removed . from registry.");
    expect(run(["projects", "list"], dir, registry).out).toContain("No projects registered yet");
  });
});
