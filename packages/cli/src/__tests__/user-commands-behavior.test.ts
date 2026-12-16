import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Human-readable behavior of `stack telemetry`, `stack providers` and
 * `stack list`. The `--json` contracts live in list-json.test.ts; this pins
 * what a person at a terminal sees and what state the commands leave behind.
 */

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "index.ts");

const created: string[] = [];
afterEach(() => {
  while (created.length > 0) rmSync(created.pop() as string, { recursive: true, force: true });
});

function home(): string {
  const d = mkdtempSync(join(tmpdir(), "stack-user-cmds-"));
  created.push(d);
  return d;
}

function stack(args: string[], cwd: string) {
  // Same HOME across calls so telemetry state persists between them.
  const r = spawnSync("bun", [CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: cwd, NO_COLOR: "1", STACK_NO_UPDATE_CHECK: "1" },
    timeout: 20_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout, stderr: r.stderr };
}

describe("stack telemetry", () => {
  test("is opt-in: a fresh machine reports disabled, bare command is status", () => {
    const h = home();
    const bare = stack(["telemetry"], h);
    expect(bare.code).toBe(0);
    expect(bare.out).toContain("telemetry disabled");
    expect(bare.out).toContain("stack telemetry enable");
  });

  test("enable then disable round-trips and status follows", () => {
    const h = home();
    expect(stack(["telemetry", "enable"], h).out).toContain("telemetry enabled");
    expect(stack(["telemetry", "status"], h).out).toContain("telemetry enabled");
    expect(stack(["telemetry", "disable"], h).out).toContain("telemetry disabled");
    const after = stack(["telemetry", "status"], h);
    expect(after.out).toContain("telemetry disabled");
  });

  test("STACK_TELEMETRY=0 overrides a stored opt-in", () => {
    const h = home();
    stack(["telemetry", "enable"], h);
    const r = spawnSync("bun", [CLI_ENTRY, "telemetry", "status"], {
      cwd: h,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: h,
        NO_COLOR: "1",
        STACK_NO_UPDATE_CHECK: "1",
        STACK_TELEMETRY: "0",
      },
      timeout: 20_000,
    });
    expect(`${r.stdout}${r.stderr}`).toContain("telemetry disabled");
  });
});

describe("stack providers", () => {
  test("groups providers by category and reports the total", () => {
    const r = stack(["providers"], home());
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("supabase");
    expect(r.stdout).toMatch(/\d+ providers total\. Add one with: stack add <name>/);
  });

  test("--category filters, ignoring case, and scopes the footer", () => {
    const all = stack(["providers", "--json"], home());
    const providers = JSON.parse(all.stdout).providers as Array<{ category: string; name: string }>;
    const cat = providers[0].category;
    const inCat = providers.filter((p) => p.category === cat);
    const r = stack(["providers", "--category", cat.toUpperCase()], home());
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`${inCat.length} providers in ${cat}.`);
    for (const p of inCat) expect(r.stdout).toContain(p.name);
    const other = providers.find((p) => p.category !== cat);
    if (other) expect(r.stdout).not.toContain(` ${other.name.padEnd(12)} `);
  });

  test("unknown category fails with a message and no provider listing", () => {
    const r = stack(["providers", "--category", "definitely-not-a-category"], home());
    expect(r.out).toContain("definitely-not-a-category");
    expect(r.stdout).not.toContain("providers total");
  });
});

describe("stack list", () => {
  test("an empty stack points at `stack add`", () => {
    const h = home();
    writeFileSync(join(h, ".stack.toml"), '[stack]\nversion = "1"\n');
    const r = stack(["list"], h);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("No services yet. Try `stack add supabase`.");
  });

  test("shows each service with region, mcp, resource and secret names", () => {
    const h = home();
    writeFileSync(
      join(h, ".stack.toml"),
      [
        "[stack]",
        'version = "1"',
        "",
        "[services.openai]",
        'provider = "openai"',
        'secrets = ["OPENAI_API_KEY", "OPENAI_ORG"]',
        'mcp = "openai"',
        "",
        "[services.bare]",
        'provider = "openai"',
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(h, ".stack.local.toml"),
      '[stack]\nproject_id = "stk_human01"\n\n[services.openai]\nresource_id = "org-1"\nregion = "us"\n',
    );
    const r = stack(["list"], h);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("stk_human01");
    expect(r.stdout).toContain("(2 services)");
    expect(r.stdout).toContain("openai @us mcp:openai");
    expect(r.stdout).toContain("resource: org-1   secrets: OPENAI_API_KEY, OPENAI_ORG");
    expect(r.stdout).toContain("resource: -   secrets: -");
  });

  test("without .stack.toml it fails non-zero", () => {
    const r = stack(["list"], home());
    expect(r.code).not.toBe(0);
  });
});
