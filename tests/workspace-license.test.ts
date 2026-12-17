import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

type Manifest = { name?: string; license?: unknown; private?: boolean; files?: unknown };

async function readManifest(path: string): Promise<Manifest> {
  return JSON.parse(await readFile(path, "utf8"));
}

/** A license declaration is valid only when it is a string with non-whitespace content. */
function hasNonemptyLicense(pkg: Manifest): boolean {
  return typeof pkg.license === "string" && pkg.license.trim().length > 0;
}

/** License link targets inside a package README's markdown links. */
function licenseLinkTargets(readme: string): string[] {
  return [...readme.matchAll(/\[[^\]]*LICENSE[^\]]*\]\(([^)\s]+)\)/gi)].map((m) => m[1] as string);
}

async function workspaceManifests(): Promise<{ dir: string; pkg: Manifest }[]> {
  const entries = await readdir(join(root, "packages"), { withFileTypes: true });
  const packageDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  expect(packageDirs.length).toBeGreaterThan(0);

  const out: { dir: string; pkg: Manifest }[] = [];
  for (const dir of packageDirs) {
    const manifestPath = join(root, "packages", dir, "package.json");
    try {
      await access(manifestPath);
    } catch {
      continue; // not a package directory (e.g. packages/plugin)
    }
    out.push({ dir, pkg: await readManifest(manifestPath) });
  }
  return out;
}

test("hasNonemptyLicense rejects missing, empty, blank and non-string values", () => {
  expect(hasNonemptyLicense({})).toBe(false);
  expect(hasNonemptyLicense({ license: "" })).toBe(false);
  expect(hasNonemptyLicense({ license: "   " })).toBe(false);
  expect(hasNonemptyLicense({ license: null })).toBe(false);
  expect(hasNonemptyLicense({ license: { type: "MIT" } })).toBe(false);
  expect(hasNonemptyLicense({ license: "MIT" })).toBe(true);
});

test("every workspace package declares a nonempty license", async () => {
  const manifests = await workspaceManifests();
  expect(manifests.length).toBeGreaterThan(0);
  for (const { dir, pkg } of manifests) {
    expect(hasNonemptyLicense(pkg), `packages/${dir} must declare a nonempty license`).toBe(true);
  }
});

test("every workspace package uses the root license", async () => {
  const rootPkg = await readManifest(join(root, "package.json"));
  expect(hasNonemptyLicense(rootPkg)).toBe(true);

  for (const { dir, pkg } of await workspaceManifests()) {
    expect(pkg.license, `packages/${dir} license should equal root license`).toBe(rootPkg.license);
  }
});

test("root LICENSE matches declared SPDX license and plugin manifest agrees", async () => {
  const rootPkg = await readManifest(join(root, "package.json"));
  const rootLicense = await readFile(join(root, "LICENSE"), "utf8");
  expect(rootLicense.trim().length).toBeGreaterThan(0);
  if (rootPkg.license === "MIT") {
    expect(rootLicense.split(/\r?\n/, 1)[0]).toBe("MIT License");
  }

  const pluginManifest = await readManifest(
    join(root, "packages/plugin/.claude-plugin/plugin.json"),
  );
  expect(pluginManifest.license).toBe(rootPkg.license);
});

test("every published workspace package bundles a LICENSE copy identical to root and links locally", async () => {
  const rootLicense = await readFile(join(root, "LICENSE"), "utf8");
  const published = (await workspaceManifests()).filter(({ pkg }) => pkg.private !== true);
  expect(published.length).toBeGreaterThan(0);

  for (const { dir, pkg } of published) {
    const files = Array.isArray(pkg.files) ? pkg.files : [];
    expect(files, `packages/${dir} must include LICENSE in files`).toContain("LICENSE");

    const pkgLicense = await readFile(join(root, "packages", dir, "LICENSE"), "utf8");
    expect(pkgLicense, `packages/${dir}/LICENSE must match root LICENSE`).toBe(rootLicense);

    const readme = await readFile(join(root, "packages", dir, "README.md"), "utf8");
    const links = licenseLinkTargets(readme);
    expect(links.length, `packages/${dir}/README.md should link to its bundled LICENSE`).toBeGreaterThan(0);
    for (const target of links) {
      expect(
        target === "./LICENSE" || target === "LICENSE",
        `packages/${dir}/README.md license link should point at the bundled ./LICENSE (got ${target})`,
      ).toBe(true);
    }
  }
});

test("root README, private package READMEs, Homebrew formula, and all tracked LICENSE files agree", async () => {
  const rootPkg = await readManifest(join(root, "package.json"));
  const rootLicense = await readFile(join(root, "LICENSE"), "utf8");

  const rootReadme = await readFile(join(root, "README.md"), "utf8");
  expect(/\]\(\.?\/?LICENSE\)/.test(rootReadme)).toBe(true);

  const formula = await readFile(join(root, ".github/homebrew-formula.template.rb"), "utf8");
  expect(formula).toContain(`license "${rootPkg.license}"`);

  const publishedDirs = new Set(
    (await workspaceManifests()).filter(({ pkg }) => pkg.private !== true).map(({ dir }) => dir),
  );
  const allPackageDirs = (await readdir(join(root, "packages"), { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  for (const dir of allPackageDirs) {
    if (publishedDirs.has(dir)) continue;
    const readme = await readFile(join(root, "packages", dir, "README.md"), "utf8");
    const links = licenseLinkTargets(readme);
    expect(links.length, `packages/${dir}/README.md should link to root ../../LICENSE`).toBeGreaterThan(0);
    for (const target of links) {
      expect(
        target === "../../LICENSE",
        `packages/${dir}/README.md license link should point at ../../LICENSE (got ${target})`,
      ).toBe(true);
    }
  }

  const tracked = spawnSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" });
  expect(tracked.status, tracked.stderr).toBe(0);
  const licenseFiles = tracked.stdout
    .split("\0")
    .filter((p) => p === "LICENSE" || p.endsWith("/LICENSE"));
  expect(licenseFiles.length).toBeGreaterThan(0);
  for (const rel of licenseFiles) {
    const content = await readFile(join(root, rel), "utf8");
    expect(content, `${rel} must match root LICENSE`).toBe(rootLicense);
  }
});
