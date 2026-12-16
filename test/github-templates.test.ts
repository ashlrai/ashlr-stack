import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PROVIDERS_REF } from "../packages/core/src/catalog.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const issueTemplateDir = join(root, ".github", "ISSUE_TEMPLATE");
const prTemplatePath = join(root, ".github", "pull_request_template.md");
const REPO_BLOB_RE =
  /https:\/\/github\.com\/ashlrai\/ashlr-stack\/blob\/main\/([^\s)"'<>#]+)(?:#([^\s)"'<>]+))?/g;
const VALID_FORM_TYPES = new Set(["markdown", "input", "textarea", "dropdown", "checkboxes"]);

function githubSlug(heading: string): string {
  return heading
    .replace(/<!--.*?-->/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} -]/gu, "")
    .replace(/ /g, "-");
}

function headingAnchors(filePath: string): Set<string> {
  const anchors = new Set<string>();
  const counts = new Map<string, number>();
  let inFence = false;
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    if (/^(`{3,}|~{3,})/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
    if (m) {
      const base = githubSlug(m[1]!);
      const seen = counts.get(base) ?? 0;
      counts.set(base, seen + 1);
      anchors.add(seen === 0 ? base : `${base}-${seen}`);
    }
  }
  return anchors;
}

function parseIssueFormFields(content: string): { type: string; id?: string }[] {
  const body = content.split(/^body:\s*$/m)[1];
  if (!body) return [];
  const items: { type: string; id?: string }[] = [];
  for (const chunk of body.split(/^  - type:\s*/m).slice(1)) {
    const type = chunk.split(/\r?\n/, 1)[0]?.trim() ?? "";
    const id = chunk.match(/^    id:\s*([A-Za-z0-9_-]+)\s*$/m)?.[1];
    items.push({ type, id });
  }
  return items;
}

function dropdownOptions(content: string, fieldId: string): string[] {
  const section = content.split(new RegExp(`^    id:\\s*${fieldId}\\s*$`, "m"))[1];
  if (!section) return [];
  const optionsBlock = section.split(/^      options:\s*$/m)[1]?.split(/^    \w|^  - /m)[0] ?? "";
  return [...optionsBlock.matchAll(/^        - (.+)$/gm)].map((m) => m[1]!.trim());
}

describe("GitHub contributor templates", () => {
  test("issue forms have valid structure, unique field ids, and security routing", () => {
    const files = readdirSync(issueTemplateDir)
      .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
      .sort();
    expect(files).toContain("bug_report.yml");
    expect(files).toContain("provider_request.yml");
    expect(files).toContain("config.yml");

    for (const file of files) {
      if (file === "config.yml") continue;
      const content = readFileSync(join(issueTemplateDir, file), "utf8");
      expect(content, `${file}: top-level name`).toMatch(/^name:\s*\S/m);
      expect(content, `${file}: top-level description`).toMatch(/^description:\s*\S/m);
      expect(content, `${file}: top-level body`).toMatch(/^body:\s*$/m);

      const fields = parseIssueFormFields(content);
      expect(fields.length, `${file}: form fields`).toBeGreaterThan(0);

      const ids = new Set<string>();
      for (const field of fields) {
        expect(VALID_FORM_TYPES.has(field.type), `${file}: invalid field type ${field.type}`).toBe(
          true,
        );
        if (field.type === "markdown") continue;
        expect(field.id, `${file}: non-markdown field requires id`).toBeDefined();
        expect(ids.has(field.id!), `${file}: duplicate id ${field.id}`).toBe(false);
        ids.add(field.id!);
      }
    }

    const bugForm = readFileSync(join(issueTemplateDir, "bug_report.yml"), "utf8");
    expect(bugForm).toContain("/security/advisories/new");

    const config = readFileSync(join(issueTemplateDir, "config.yml"), "utf8");
    expect(config).toMatch(/^blank_issues_enabled:\s*true\s*$/m);
    expect(config).toContain("/security/advisories/new");
    expect(config).toMatch(/^contact_links:\s*$/m);
  });

  test("provider request form covers every active catalog category", () => {
    const normalize = (label: string) => label.toLowerCase().replace(/\s+/g, "");
    const providerForm = readFileSync(join(issueTemplateDir, "provider_request.yml"), "utf8");
    const formCategories = new Set(dropdownOptions(providerForm, "category").map(normalize));
    const catalogCategories = [...new Set(PROVIDERS_REF.map((p) => p.category))].sort();
    for (const category of catalogCategories) {
      expect(
        formCategories.has(normalize(category)),
        `provider_request.yml category dropdown is missing "${category}"`,
      ).toBe(true);
    }
  });

  test("every repository blob link and anchor in GitHub templates resolves locally", () => {
    expect(existsSync(prTemplatePath)).toBe(true);
    const templateFiles = [
      prTemplatePath,
      ...readdirSync(issueTemplateDir)
        .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
        .map((name) => join(issueTemplateDir, name)),
    ];

    const anchorCache = new Map<string, Set<string>>();
    const broken: string[] = [];
    let checked = 0;

    for (const file of templateFiles) {
      const content = readFileSync(file, "utf8");
      for (const match of content.matchAll(REPO_BLOB_RE)) {
        checked++;
        const relPath = match[1]!;
        const anchor = match[2];
        const absPath = resolve(root, relPath);
        if (!existsSync(absPath)) {
          broken.push(`${file}: missing target ${relPath}`);
          continue;
        }
        if (anchor) {
          if (!anchorCache.has(absPath)) anchorCache.set(absPath, headingAnchors(absPath));
          if (!anchorCache.get(absPath)!.has(anchor)) {
            broken.push(`${file}: missing anchor #${anchor} in ${relPath}`);
          }
        }
      }
    }

    expect(checked).toBeGreaterThan(0);
    expect(broken).toEqual([]);
  });

  test("stale scratch notes are not committed at the repository root", () => {
    for (const stale of ["DEMO_SCRIPT.md", "STRATEGY.md", "RESULT.md"]) {
      expect(existsSync(join(root, stale)), `${stale} should not exist at repo root`).toBe(false);
    }
  });
});
