import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __resetPhantomCache, __setPhantomSpawn } from "../phantom.ts";
import { webhookStubFor, wirePhantomForRecipe } from "./phantom-wire.ts";
import type { Recipe } from "./recipe.ts";

// Stubbed `phantom` subprocess, like phantom-wire-order.test.ts, but recording
// every argv: an empty wiring request may run the read-only probes
// (`--version`, `list --json`) but must never reach a mutating subcommand
// (`add`, `remove`, `init`) or write a file.
let installed = true;
let vault: string[] | "unreadable" = [];
let calls: string[][] = [];

function fakeSpawn(_bin: string, args: string[]) {
  calls.push([...args]);
  const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const out = new EventEmitter();
  const err = new EventEmitter();
  Object.assign(child, {
    stdout: Object.assign(out, { destroy() {} }),
    stderr: Object.assign(err, { destroy() {} }),
    stdin: { on() {}, write() {}, end() {}, destroy() {} },
    pid: undefined,
    kill() {},
    unref() {},
  });
  queueMicrotask(() => {
    if (!installed) {
      child.emit("error", Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
      return;
    }
    if (args[0] === "list") {
      if (vault === "unreadable") {
        child.emit("close", 1, null);
        return;
      }
      out.emit("data", Buffer.from(JSON.stringify(vault.map((name) => ({ name })))));
    }
    child.emit("close", 0, null);
  });
  return child;
}

function recipeOf(...names: string[]): Recipe {
  return {
    id: "empty-wire",
    query: "empty",
    createdAt: "2026-04-18T00:00:00.000Z",
    providers: names.map((name) => ({ name })),
  };
}

const EMPTY_RESULT = { present: [], missing: [], webhooks: [], skipped: [] };

it("substitutes the provider while preserving an unknown placeholder in its value", () => {
  const stub = webhookStubFor("pay${UNKNOWN}");

  expect(stub).toContain("webhook handler stub for pay${UNKNOWN}.");
  expect(stub).toContain('req.headers.get("x-webhook-signature")');
});

it("places the verification warning between reading the body and handling the request", () => {
  for (const provider of ["stripe", "clerk", "supabase", "github", "other"]) {
    const stub = webhookStubFor(provider);
    const bodyRead = stub.indexOf("const body = await req.text();");
    const warning = stub.indexOf("TODO(security): signature verification is NOT implemented here");
    const processing = stub.indexOf('return new Response("ok", { status: 200 });');

    expect(bodyRead).toBeGreaterThanOrEqual(0);
    expect(warning).toBeGreaterThan(bodyRead);
    expect(processing).toBeGreaterThan(warning);
    expect(stub.slice(warning, processing)).toContain("parse, trust, or act on the body");
  }
});

describe("ai/phantom-wire empty wiring request", () => {
  let savedPath: string | undefined;
  let binDir: string;
  let projectDir: string;

  beforeEach(() => {
    savedPath = process.env.PATH;
    binDir = realpathSync(mkdtempSync(join(tmpdir(), "wire-empty-bin-")));
    // The project dir starts empty and must stay empty: no `.stack/` tree,
    // no webhook stubs, nothing.
    projectDir = realpathSync(mkdtempSync(join(tmpdir(), "wire-empty-")));
    // Binary only needs to resolve on PATH; spawn is stubbed. `.sh` target
    // matches the sibling tests (macOS provenance policy).
    writeFileSync(join(binDir, "phantom.sh"), "#!/bin/sh\n");
    chmodSync(join(binDir, "phantom.sh"), 0o755);
    symlinkSync(join(binDir, "phantom.sh"), join(binDir, "phantom"));
    if (process.platform === "win32") writeFileSync(join(binDir, "phantom.exe"), "");
    process.env.PATH = binDir;
    installed = true;
    vault = [];
    calls = [];
    __resetPhantomCache();
    __setPhantomSpawn(fakeSpawn as never);
  });

  afterEach(() => {
    __setPhantomSpawn();
    if (savedPath === undefined) Reflect.deleteProperty(process.env, "PATH");
    else process.env.PATH = savedPath;
    __resetPhantomCache();
    rmSync(binDir, { recursive: true, force: true });
    rmSync(projectDir, { recursive: true, force: true });
  });

  it("returns the documented empty result and performs no write for a providerless recipe", async () => {
    const r = await wirePhantomForRecipe(recipeOf(), { cwd: projectDir });

    expect(r).toEqual(EMPTY_RESULT);
    // Nothing requested, so no process ran at all: no install probe, no
    // `list`, and certainly no `add`, `remove`, or `init`.
    expect(calls).toEqual([]);
    expect(readdirSync(projectDir)).toEqual([]);
  });

  it("performs no write for a providerless recipe even when the vault is unreadable", async () => {
    vault = "unreadable";
    const r = await wirePhantomForRecipe(recipeOf(), { cwd: projectDir });

    // The unreadable vault leaves nothing to skip: every list stays empty.
    expect(r).toEqual(EMPTY_RESULT);
    expect(calls).toEqual([]);
    expect(readdirSync(projectDir)).toEqual([]);
  });

  it("performs no write for a providerless recipe when phantom is not installed", async () => {
    installed = false;
    const r = await wirePhantomForRecipe(recipeOf(), { cwd: projectDir });

    // With no providers there is nothing to skip and no stub to write, so a
    // missing phantom still yields the documented empty result.
    expect(r).toEqual(EMPTY_RESULT);
    expect(calls).toEqual([]);
    expect(readdirSync(projectDir)).toEqual([]);
  });

  it("includes the signature warning in every webhook example when Phantom is missing", async () => {
    installed = false;
    const providers = ["stripe", "clerk", "supabase", "github"];
    const result = await wirePhantomForRecipe(recipeOf(...providers), { cwd: projectDir });

    expect(result.skipped).toEqual(providers);
    expect(result.webhooks).toEqual(
      providers.map((provider) => join(projectDir, ".stack", "webhooks", `${provider}.ts`)),
    );
    for (const path of result.webhooks) {
      const example = readFileSync(path, "utf8");
      expect(example).toContain("signature verification is NOT implemented here");
      expect(example).toContain("does not verify signatures");
      expect(example).toMatch(/^\/\/ export async function handle\w+Webhook\(req: Request\)/m);
      // Every nonempty line must remain a comment, including the handler body.
      // A generated example must never register or export an active handler.
      for (const line of example.split("\n")) {
        expect(line.trim() === "" || line.trimStart().startsWith("//")).toBe(true);
      }
    }
  });

  it("spawns nothing and writes nothing when the request opts out with noWire", async () => {
    // `--no-wire` returns before the install probe: providers or not, an
    // opted-out request must not touch phantom or the filesystem at all.
    for (const recipe of [recipeOf(), recipeOf("stripe", "github")]) {
      calls = [];
      const r = await wirePhantomForRecipe(recipe, { cwd: projectDir, noWire: true });

      expect(r).toEqual(EMPTY_RESULT);
      expect(calls).toEqual([]);
      expect(readdirSync(projectDir)).toEqual([]);
    }
  });
});
