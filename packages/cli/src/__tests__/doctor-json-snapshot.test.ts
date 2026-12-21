import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALL_STEP, type NextStep } from "@ashlr/stack-core/next-step";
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

function redactProject(output: string, project: string): string {
  const forms = new Set<string>();
  const add = (value: string) => {
    forms.add(value);
    forms.add(value.replaceAll("\\", "/"));
    forms.add(value.replaceAll("/", "\\"));
  };
  add(project);
  try {
    add(realpathSync.native(project));
  } catch {
    // The logical path is enough when the OS cannot canonicalize it.
  }
  let text = output;
  for (const form of [...forms]
    .filter((form) => form.length > 1)
    .sort((a, b) => b.length - a.length)) {
    text = text.replaceAll(form, "<project>");
    // JSON.stringify writes each backslash twice. Replace that form too.
    text = text.replaceAll(form.replaceAll("\\", "\\\\"), "<project>");
  }
  text = text.replace(
    /[A-Za-z]:(?:\\\\|\/|\\)(?:[^/\\\r\n"]+(?:\\\\|\/|\\))*stack-doctor-snapshot-[^/\\"\r\n]+/g,
    "<project>",
  );
  return text.replaceAll("<project>\\\\", "<project>/").replaceAll("<project>\\", "<project>/");
}

// The Phantom install step differs by platform (brew, a curl script, or a
// download page). The snapshots and expectations below record the macOS form.
const MAC_INSTALL: NextStep = {
  summary: "Install Phantom for secret storage.",
  command: "brew install ashlrai/phantom/phantom",
};
const stepText = (step: NextStep) =>
  `${step.summary}${step.command ? ` Run \`${step.command}\`.` : ""}`;

function withMacInstallStep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withMacInstallStep);
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value);
  return entries.length === 2 &&
    "summary" in value &&
    "command" in value &&
    value.summary === INSTALL_STEP.summary &&
    value.command === INSTALL_STEP.command
    ? // A copy: toMatchObject writes its matchers into the object it is given.
      { ...MAC_INSTALL }
    : Object.fromEntries(entries.map(([key, inner]) => [key, withMacInstallStep(inner)]));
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
  // Only the scratch project path varies. Preserve every output field and value.
  const output = redactProject(result.stdout.toString(), home);
  if (!json) return output.replaceAll(stepText(INSTALL_STEP), stepText(MAC_INSTALL));
  const parsed: unknown = JSON.parse(output);
  expect(checkDoctor(parsed, HANDSHAKE_CONTRACT)).toEqual([]);
  return withMacInstallStep(parsed);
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
