import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_ENTRY } from "./_cli.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "stack-onboard-cli-"));
  mkdirSync(join(home, ".gemini"));
  mkdirSync(join(home, ".cursor"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(...args: string[]) {
  const emptyBin = join(home, "bin");
  mkdirSync(emptyBin, { recursive: true });
  return spawnSync(process.execPath, [CLI_ENTRY, "onboard", "--home", home, ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: emptyBin, NO_COLOR: "1", CI: "1", STACK_TELEMETRY: "0" },
  });
}

describe("stack onboard", () => {
  test("default run is a plan and writes nothing", () => {
    const r = run("--json");
    expect(r.status).toBe(0);
    const plan = JSON.parse(r.stdout);
    expect(plan.mode).toBe("plan");
    expect(plan.clients.filter((c: { willWrite: boolean }) => c.willWrite)).toHaveLength(2);
    expect(existsSync(join(home, ".gemini", "settings.json"))).toBe(false);
  });

  test("--apply wires detected clients and --undo reverses it", () => {
    const a = run("--apply", "--json");
    expect(a.status).toBe(0);
    const applied = JSON.parse(a.stdout);
    expect(applied.written).toHaveLength(2);
    const settings = JSON.parse(readFileSync(join(home, ".gemini", "settings.json"), "utf8"));
    expect(settings.mcpServers["ashlr-hub"].command).toBe("ashlr");
    const u = run("--undo", "--json");
    expect(u.status).toBe(0);
    expect(existsSync(join(home, ".gemini", "settings.json"))).toBe(false);
  });

  test("rejects an unknown client with exit code 1, as JSON with --json", () => {
    const r = run("--client", "vim");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Unknown client: vim");
    const j = run("--client", "vim", "--json");
    expect(j.status).toBe(1);
    expect(JSON.parse(j.stdout).error).toContain("Unknown client: vim");
  });

  test("--client limits the plan to the named clients, in the order given", () => {
    const r = run("--client", "gemini,claude", "--json");
    expect(r.status).toBe(0);
    const plan = JSON.parse(r.stdout);
    expect(plan.clients.map((c: { client: string }) => c.client)).toEqual(["gemini", "claude"]);
    // claude has no ~/.claude here and no binary on PATH: reported, not written.
    expect(plan.clients[1]).toMatchObject({ state: "not-detected", willWrite: false });
  });

  test("--all also plans clients that are not installed", () => {
    const plan = JSON.parse(run("--all", "--json").stdout);
    expect(plan.clients.every((c: { willWrite: boolean }) => c.willWrite)).toBe(true);
    expect(plan.clients).toHaveLength(4);
  });

  test("a second --apply changes nothing", () => {
    expect(run("--apply").status).toBe(0);
    const again = run("--apply");
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("Nothing to change.");
    expect(again.stdout).not.toContain("wrote ");
  });

  test("an unreadable config is reported as an error and exits 1 without writing", () => {
    const settings = join(home, ".gemini", "settings.json");
    writeFileSync(settings, "{ not json");
    const plan = run("--json");
    expect(plan.status).toBe(1);
    const gemini = JSON.parse(plan.stdout).clients.find(
      (c: { client: string }) => c.client === "gemini",
    );
    expect(gemini).toMatchObject({ state: "error", willWrite: false });
    const applied = run("--apply");
    expect(applied.status).toBe(1);
    expect(readFileSync(settings, "utf8")).toBe("{ not json");
  });

  test("a repeated --client name is planned once and --undo restores the original file", () => {
    // Regression: `gemini,gemini` wrote the file twice under one backup stamp,
    // so the second backup overwrote the original with the already-wired file.
    const settings = join(home, ".gemini", "settings.json");
    const original = '{"theme":"dark"}\n';
    writeFileSync(settings, original);
    const plan = JSON.parse(run("--client", "gemini,gemini", "--json").stdout);
    expect(plan.clients).toHaveLength(1);
    const applied = JSON.parse(run("--client", "gemini,gemini", "--apply", "--json").stdout);
    expect(applied.written).toHaveLength(1);
    expect(readFileSync(settings, "utf8")).toContain("ashlr-hub");
    const undo = run("--undo");
    expect(undo.status).toBe(0);
    expect(readFileSync(settings, "utf8")).toBe(original);
  });

  test("--undo --json with nothing to undo is a JSON error", () => {
    const r = run("--undo", "--json");
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).error).toContain("nothing to undo");
  });
});
