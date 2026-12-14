import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeShimmedExecutable } from "../../../core/src/__tests__/_harness.ts";
import { version } from "../../package.json";
import { ECOSYSTEM_TOOLS, HANDSHAKE_CONTRACT } from "../lib/ecosystem.ts";
import { checkDoctor } from "../lib/handshake-conformance.ts";

const entry = join(import.meta.dir, "..", "index.ts");
let home: string;
let bin: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "stack-doctor-snapshot-")));
  bin = join(home, "bin");
  mkdirSync(bin);
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

// Absolute interpreter and an exclusive PATH keep real companions out of the run.
function companion(command: string, body: string) {
  writeShimmedExecutable(bin, command, `#!${process.execPath}\n${body}\n`, "mjs");
}

function phantom() {
  companion(
    "phantom",
    `const args = process.argv.slice(2);
if (args[0] === "--version") console.log("phantom 0.7.9");
else if (args[0] === "list") console.log("[]");
else process.exit(1);`,
  );
}

function project(service = "") {
  writeFileSync(
    join(home, ".stack.toml"),
    `[stack]\nversion = "1"\n${service ? `\n[services.${service}]\nprovider = "${service}"\nsecrets = []\n` : ""}`,
  );
  writeFileSync(join(home, ".stack.local.toml"), '[stack]\nproject_id = "stk_snapshot"\n');
}

function doctor(args: string[], code: number, json = true) {
  const result = Bun.spawnSync([process.execPath, entry, "doctor", ...args], {
    cwd: home,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
    env: {
      HOME: home,
      PATH: bin,
      STACK_REGISTRY_DIR: join(home, "registry"),
      STACK_NO_UPDATE_CHECK: "1",
      STACK_TELEMETRY: "0",
      DO_NOT_TRACK: "1",
      NO_COLOR: "1",
      CI: "1",
    },
  });
  expect(result.signalCode).toBeUndefined();
  expect(result.exitCode, result.stderr.toString()).toBe(code);
  expect(result.stderr.toString()).toBe("");
  // Only the scratch project path varies. JSON escapes backslashes, and Windows
  // may spell the same directory with an 8.3 short name. Preserve every field.
  const output = scrubProjectPath(result.stdout.toString(), home);
  if (!json) return output.replaceAll("\\", "/");
  const parsed: unknown = forwardSlashes(JSON.parse(output));
  expect(checkDoctor(parsed, HANDSHAKE_CONTRACT)).toEqual([]);
  return parsed;
}

function forwardSlashes(value: unknown): unknown {
  if (typeof value === "string") return value.replaceAll("\\", "/");
  if (Array.isArray(value)) return value.map(forwardSlashes);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, forwardSlashes(entry)]),
    );
  }
  return value;
}

function scrubProjectPath(text: string, project: string): string {
  const leaf = project.split(/[\\/]/).pop() ?? project;
  const leafRe = leaf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const separator = "(?:\\\\\\\\|/|\\\\)";
  return text
    .replaceAll(project, "<project>")
    .replaceAll(project.replaceAll("\\", "\\\\"), "<project>")
    .replace(
      new RegExp(`[A-Za-z]:${separator}(?:[^\\s"'\\\\/]+${separator})*${leafRe}`, "g"),
      "<project>",
    );
}

function ecosystem(healthy = false) {
  const handshake = {
    kind: "ashlr.handshake",
    schema_version: 1,
    name: "locus",
    command: "locus",
    version: "0.5.2",
    protocols: { "ashlr.handshake": 1 },
    capabilities: ["doctor-json", "doctor-fix"],
    health: { status: "degraded", checks: [] },
    edits: ["~/.locus/"],
    receipts: [],
  };
  const answer = (value: unknown) =>
    `if (JSON.stringify(process.argv.slice(2)) !== '["--ashlr-handshake","--json"]') process.exit(2);
console.log(${JSON.stringify(JSON.stringify(value))});`;
  if (healthy) {
    for (const tool of ECOSYSTEM_TOOLS)
      companion(
        tool.command,
        answer({ ...handshake, ...tool, health: { status: "ok", checks: [] } }),
      );
    return;
  }
  companion("locus", answer(handshake));
  companion(
    "phm",
    answer({
      ...handshake,
      name: "phantom",
      command: "phm",
      health: { status: "ok", checks: [] },
      edits: [],
    }),
  );
  companion("lexicon", answer({ kind: "ashlr.handshake", schema_version: 1, version: "0.1.0" }));
  companion("phantom", 'console.log("unknown option --ashlr-handshake"); process.exitCode = 1;');
}

describe("doctor CLI output snapshots", () => {
  test("healthy components: typed JSON identifies the schema and CLI version, with no fixes", () => {
    ecosystem(true);
    expect(doctor(["--ecosystem", "--json"], 0)).toMatchObject({
      schema: "ashlr.stack.doctor/v1",
      schema_version: 1,
      version,
      status: "ok",
      ecosystem: ECOSYSTEM_TOOLS.map((tool) => ({
        ...tool,
        installed: true,
        status: "ok",
        fix: null,
      })),
      next_steps: [],
    });
    const text = doctor(["--ecosystem"], 0, false);
    expect(text).not.toContain("Fix:");
    for (const tool of ECOSYSTEM_TOOLS) expect(text).toContain(`ok   ${tool.name}`);
  });

  test("missing components: every tool has one actionable fix, without installing anything", () => {
    const fixes = ECOSYSTEM_TOOLS.map((tool) => ({
      summary: expect.any(String),
      command:
        tool.name === "phantom-secrets"
          ? "brew install ashlrai/phantom/phantom"
          : tool.name === "ashlr-plugin"
            ? null
            : `stack doctor --ecosystem --install ${tool.name}`,
    }));
    expect(doctor(["--ecosystem", "--json"], 0)).toMatchObject({
      schema: "ashlr.stack.doctor/v1",
      version,
      ecosystem: ECOSYSTEM_TOOLS.map((tool, i) => ({
        ...tool,
        installed: false,
        status: "missing",
        fix: fixes[i],
      })),
    });
    const text = doctor(["--ecosystem"], 0, false);
    expect(String(text).match(/Fix:/g)).toHaveLength(ECOSYSTEM_TOOLS.length);
    expect(text).toContain("https://github.com/ashlrai/ashlr-plugin#install");
    for (const fix of fixes) if (fix.command) expect(text).toContain(fix.command);
  });

  test("--json without a project", () => {
    expect(doctor(["--json"], 1)).toMatchSnapshot();
  });

  test("--json without Phantom", () => {
    project();
    expect(doctor(["--json"], 1)).toMatchSnapshot();
  });

  test("--json with no services", () => {
    project();
    phantom();
    expect(doctor(["--json"], 0)).toMatchSnapshot();
  });

  test("--json with a failing service", () => {
    project("unregistered");
    phantom();
    expect(doctor(["--json"], 1)).toMatchSnapshot();
  });

  test("--ecosystem --json with healthy, degraded, drifting, old and missing companions", () => {
    ecosystem();
    expect(doctor(["--ecosystem", "--json"], 0)).toMatchSnapshot();
  });

  test("--ecosystem human output with the same fake companions", () => {
    ecosystem();
    expect(doctor(["--ecosystem"], 0, false)).toMatchSnapshot();
  });
});
