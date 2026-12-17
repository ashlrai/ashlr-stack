import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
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
const STALE_ROOT_NOTES = new Set(["DEMO_SCRIPT.md", "STRATEGY.md", "RESULT.md", "BRIDGE_NOTES.md"]);
const FORBIDDEN_TRACKED_RE =
  /(?:^|\/)(?:dist|build|out|\.astro|\.next|\.vercel|\.wrangler|\.turbo|\.cache|\.bridge-evidence|coverage|node_modules)\/|(?:^|\/)\.DS_Store$|\.(?:tsbuildinfo|log)$/;

type IssueFormField = {
  type?: unknown;
  id?: unknown;
  attributes?: { options?: unknown };
};

type IssueForm = {
  name?: unknown;
  description?: unknown;
  body?: unknown;
};

type IssueConfig = {
  blank_issues_enabled?: unknown;
  contact_links?: Array<{ name?: unknown; url?: unknown; about?: unknown }>;
};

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

function parseIssueFormFallback(content: string): IssueForm {
  const name = content.match(/^name:\s*(.+)$/m)?.[1]?.trim();
  const description = content.match(/^description:\s*(.+)$/m)?.[1]?.trim();
  const bodySection = content.split(/^body:\s*$/m)[1] ?? "";
  const body: IssueFormField[] = [];
  for (const chunk of bodySection.split(/^  - type:\s*/m).slice(1)) {
    const type = chunk.split(/\r?\n/, 1)[0]?.trim() ?? "";
    const id = chunk.match(/^    id:\s*([A-Za-z0-9_-]+)\s*$/m)?.[1];
    const optionsBlock = chunk.split(/^      options:\s*$/m)[1]?.split(/^    \w|^  - /m)[0] ?? "";
    const options = [...optionsBlock.matchAll(/^        - (.+)$/gm)].map((m) => m[1]!.trim());
    body.push({
      type,
      ...(id ? { id } : {}),
      ...(options.length > 0 ? { attributes: { options } } : {}),
    });
  }
  return { name, description, body };
}

function parseIssueConfigFallback(content: string): IssueConfig {
  const blank = /^blank_issues_enabled:\s*true\s*$/m.test(content);
  const linksSection = content.split(/^contact_links:\s*$/m)[1] ?? "";
  const links = linksSection
    .split(/^  - name:\s*/m)
    .slice(1)
    .map((chunk) => ({
      name: chunk.split(/\r?\n/, 1)[0]?.trim(),
      url: chunk.match(/^    url:\s*(.+)$/m)?.[1]?.trim(),
      about: chunk.match(/^    about:\s*(.+)$/m)?.[1]?.trim(),
    }));
  return { blank_issues_enabled: blank, contact_links: links };
}

function parseYaml<T>(filePath: string, kind: "form" | "config"): T {
  const raw = readFileSync(filePath, "utf8");
  const yaml = (Bun as unknown as { YAML?: { parse?: (input: string) => unknown } }).YAML;
  if (typeof yaml?.parse === "function") {
    return yaml.parse(raw) as T;
  }
  return (kind === "config" ? parseIssueConfigFallback(raw) : parseIssueFormFallback(raw)) as T;
}

function findForbiddenTrackedPaths(paths: readonly string[]): string[] {
  return paths.filter((p) => STALE_ROOT_NOTES.has(p) || FORBIDDEN_TRACKED_RE.test(p));
}

describe("GitHub contributor templates", () => {
  test("issue forms are valid YAML with unique field ids and security routing", () => {
    const files = readdirSync(issueTemplateDir)
      .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
      .sort();
    expect(files).toContain("bug_report.yml");
    expect(files).toContain("feature_request.yml");
    expect(files).toContain("provider_request.yml");
    expect(files).toContain("config.yml");

    for (const file of files) {
      if (file === "config.yml") continue;
      const parsed = parseYaml<IssueForm>(join(issueTemplateDir, file), "form");
      expect(typeof parsed.name === "string" && parsed.name.trim().length > 0, `${file}: name`).toBe(
        true,
      );
      expect(
        typeof parsed.description === "string" && parsed.description.trim().length > 0,
        `${file}: description`,
      ).toBe(true);
      expect(Array.isArray(parsed.body) && parsed.body.length > 0, `${file}: body`).toBe(true);

      const ids = new Set<string>();
      for (const field of parsed.body as IssueFormField[]) {
        expect(
          typeof field.type === "string" && VALID_FORM_TYPES.has(field.type),
          `${file}: invalid field type ${String(field.type)}`,
        ).toBe(true);
        if (field.type === "markdown") continue;
        expect(
          typeof field.id === "string" && /^[A-Za-z0-9_-]+$/.test(field.id),
          `${file}: non-markdown field requires valid id`,
        ).toBe(true);
        expect(ids.has(field.id as string), `${file}: duplicate id ${String(field.id)}`).toBe(
          false,
        );
        ids.add(field.id as string);
        if (field.type === "dropdown") {
          expect(
            Array.isArray(field.attributes?.options) && field.attributes.options.length > 0,
            `${file}: dropdown ${String(field.id)} requires options`,
          ).toBe(true);
        }
      }
    }

    const bugForm = readFileSync(join(issueTemplateDir, "bug_report.yml"), "utf8");
    expect(bugForm).toContain("/security/advisories/new");

    const config = parseYaml<IssueConfig>(join(issueTemplateDir, "config.yml"), "config");
    expect(config.blank_issues_enabled).toBe(true);
    expect(Array.isArray(config.contact_links) && config.contact_links.length > 0).toBe(true);
    for (const link of config.contact_links ?? []) {
      expect(typeof link.name === "string" && link.name.length > 0).toBe(true);
      expect(typeof link.url === "string" && link.url.startsWith("https://")).toBe(true);
      expect(typeof link.about === "string" && link.about.length > 0).toBe(true);
    }
    expect(
      (config.contact_links ?? []).some(
        (link) => typeof link.url === "string" && link.url.includes("/security/advisories/new"),
      ),
    ).toBe(true);
  });

  test("provider request form covers every active catalog category", () => {
    const normalize = (label: string) => label.toLowerCase().replace(/\s+/g, "");
    const providerForm = parseYaml<IssueForm>(join(issueTemplateDir, "provider_request.yml"), "form");
    const categoryField = (providerForm.body as IssueFormField[]).find((f) => f.id === "category");
    const options = Array.isArray(categoryField?.attributes?.options)
      ? (categoryField.attributes.options as string[])
      : [];
    const formCategories = new Set(options.map(normalize));
    const catalogCategories = [...new Set(PROVIDERS_REF.map((p) => p.category))].sort();
    for (const category of catalogCategories) {
      expect(
        formCategories.has(normalize(category)),
        `provider_request.yml category dropdown is missing "${category}"`,
      ).toBe(true);
    }
  });

  test("pull request template includes verification checklist and contributor links", () => {
    expect(existsSync(prTemplatePath)).toBe(true);
    const prTemplate = readFileSync(prTemplatePath, "utf8");
    expect(prTemplate).toContain("## What changed and why");
    expect(prTemplate).toContain("## Verification");
    expect(prTemplate).toContain("- [ ] ");
    expect(prTemplate).toContain("CONTRIBUTING.md#run-the-gate-locally");
    expect(prTemplate).toContain("CONTRIBUTING.md#contribute-with-an-agent");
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

  test("stale scratch notes and build outputs are not committed to git", () => {
    for (const stale of ["DEMO_SCRIPT.md", "STRATEGY.md", "RESULT.md"]) {
      expect(existsSync(join(root, stale)), `${stale} should not exist at repo root`).toBe(false);
    }
    expect(
      findForbiddenTrackedPaths([
        "README.md",
        "packages/cli/dist/index.js",
        "packages/site/.astro/types.d.ts",
        "coverage/lcov.info",
        ".bridge-evidence/run.json",
        "BRIDGE_NOTES.md",
        "tsconfig.tsbuildinfo",
      ]),
    ).toEqual([
      "packages/cli/dist/index.js",
      "packages/site/.astro/types.d.ts",
      "coverage/lcov.info",
      ".bridge-evidence/run.json",
      "BRIDGE_NOTES.md",
      "tsconfig.tsbuildinfo",
    ]);

    const tracked = spawnSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    expect(tracked.status, tracked.stderr).toBe(0);
    const paths = tracked.stdout.split("\0").filter(Boolean);
    expect(paths.length).toBeGreaterThan(0);
    expect(findForbiddenTrackedPaths(paths)).toEqual([]);
  });
});
