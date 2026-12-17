import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findProviderRef } from "../catalog.ts";
import { listProviderNames } from "../providers/index.ts";
import { BUNDLED_TEMPLATES } from "../templates.generated.ts";
import { listTemplates, loadTemplate } from "../templates.ts";

const TEMPLATES_ROOT = join(import.meta.dir, "..", "..", "..", "..", "templates");

describe("starter templates", () => {
  test("all templates reference only registered providers", async () => {
    const providerNames = new Set(listProviderNames());
    const templates = listTemplates();
    expect(templates.length).toBeGreaterThanOrEqual(4);
    for (const name of templates) {
      const template = await loadTemplate(name);
      expect(template).toBeDefined();
      for (const [serviceName, spec] of Object.entries(template?.services ?? {})) {
        const providerName = spec.provider ?? serviceName;
        expect(providerNames.has(providerName)).toBe(true);
      }
    }
  });

  test("every template declares at least one environment", async () => {
    for (const name of listTemplates()) {
      const template = await loadTemplate(name);
      expect(template?.environments?.length ?? 0).toBeGreaterThanOrEqual(1);
    }
  });

  test("every template service declares only catalog secrets for its provider", async () => {
    for (const name of listTemplates()) {
      const template = await loadTemplate(name);
      for (const [serviceName, spec] of Object.entries(template?.services ?? {})) {
        const providerName = spec.provider ?? serviceName;
        const catalog = findProviderRef(providerName);
        expect(catalog, `${name}: missing catalog entry for ${providerName}`).toBeDefined();
        const allowed = new Set(catalog?.secrets ?? []);
        for (const secret of spec.secrets ?? []) {
          expect(allowed.has(secret), `${name}.${serviceName}: unknown secret ${secret}`).toBe(
            true,
          );
        }
      }
    }
  });
});

describe("embedded templates", () => {
  const cwd = process.cwd();
  const saved = process.env.STACK_TEMPLATES_DIR;
  const scratch: string[] = [];
  function tmp(): string {
    const dir = mkdtempSync(join(tmpdir(), "stack-templates-"));
    scratch.push(dir);
    return dir;
  }
  afterEach(() => {
    process.chdir(cwd);
    if (saved === undefined) Reflect.deleteProperty(process.env, "STACK_TEMPLATES_DIR");
    else process.env.STACK_TEMPLATES_DIR = saved;
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  // The npm bundle and the standalone binaries have no templates/ directory
  // beside them, so the embedded copy is the only one an installed CLI sees.
  test("templates.generated.ts matches templates/*/stack.toml", () => {
    const onDisk: Record<string, string> = {};
    for (const entry of readdirSync(TEMPLATES_ROOT, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      onDisk[entry.name] = readFileSync(join(TEMPLATES_ROOT, entry.name, "stack.toml"), "utf-8");
    }
    // Stale? Run: node scripts/gen-bundled-templates.mjs
    expect(BUNDLED_TEMPLATES).toEqual(onDisk);
    expect(Object.keys(BUNDLED_TEMPLATES)).toEqual(Object.keys(onDisk).sort());
  });

  test("a templates/ folder in the working directory is not a template source", () => {
    Reflect.deleteProperty(process.env, "STACK_TEMPLATES_DIR");
    const project = tmp();
    mkdirSync(join(project, "templates", "emails"), { recursive: true });
    writeFileSync(join(project, "templates", "emails", "stack.toml"), '[stack]\nversion = "1"\n');
    process.chdir(project);
    expect(listTemplates()).toEqual(Object.keys(BUNDLED_TEMPLATES).sort());
  });

  test("STACK_TEMPLATES_DIR replaces the embedded set", async () => {
    const dir = tmp();
    mkdirSync(join(dir, "mine"));
    mkdirSync(join(dir, "not-a-template"));
    writeFileSync(join(dir, "mine", "stack.toml"), '[stack]\nversion = "1"\ntemplate = "mine"\n');
    process.env.STACK_TEMPLATES_DIR = dir;
    expect(listTemplates()).toEqual(["mine"]);
    expect((await loadTemplate("mine"))?.stack.template).toBe("mine");
    expect(await loadTemplate("nextjs-supabase-posthog")).toBeUndefined();
    expect(await loadTemplate("toString")).toBeUndefined();
  });
});
