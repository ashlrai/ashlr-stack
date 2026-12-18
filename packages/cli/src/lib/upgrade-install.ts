import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { readJsonFile } from "@ashlr/stack-core/json-file";
import { resolvePathCommand, windowsScriptLaunch } from "../../../core/src/phantom-process.ts";

const exec = promisify(execFile);
const PACKAGE = "@ashlr/stack";
export type UpgradeRunner = (command: string, args: string[]) => Promise<string>;

// Never forward subprocess output: npm diagnostics can contain credentials.
const run: UpgradeRunner = async (command, args) => {
  try {
    const found = resolvePathCommand(command) ?? command;
    const launch = windowsScriptLaunch(found, args);
    const result = await exec(launch?.file ?? found, launch?.args ?? args, {
      timeout: command === "npm" ? 120_000 : 15_000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, STACK_NO_UPDATE_CHECK: "1" },
      ...(launch?.windowsVerbatimArguments ? { windowsVerbatimArguments: true as const } : {}),
    });
    return result.stdout.trim();
  } catch {
    const failed = `npm ${args.slice(0, 2).join(" ")}`;
    throw new Error(
      command === "npm"
        ? `\`${failed}\` failed or timed out. Nothing was changed. Run it yourself to see npm's error (often network, permissions or a stale cache), then retry \`stack upgrade\`.`
        : "The CLI health check failed or timed out. Nothing was changed. Check that `node --version` runs in this terminal, then retry `stack upgrade`.",
    );
  }
};

function absoluteInstallRoot(value: string): boolean {
  if (process.platform === "win32")
    return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
  return value.startsWith("/");
}

export function isReleaseVersion(version: unknown): version is string {
  return typeof version === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version);
}

async function health(directory: string, version: string, runner: UpgradeRunner): Promise<void> {
  const manifest = await readJsonFile<{ name?: unknown; version?: unknown }>(
    join(directory, "package.json"),
  );
  if (manifest.name !== PACKAGE || manifest.version !== version) {
    throw new Error(
      "Installed package identity does not match the requested release. Run `npm install --global @ashlr/stack@latest` yourself, then check `stack --version`.",
    );
  }
  const entry = join(directory, "dist/index.js");
  const output = JSON.parse(await runner("node", [entry, "--version", "--json"]));
  const reinstall =
    "Run `npm install --global @ashlr/stack@latest` yourself, then check `stack --version`.";
  if (output.version !== version)
    throw new Error(
      `The CLI at ${directory} reported version ${String(output.version)}, not ${version}, so the health check failed. ${reinstall}`,
    );
  const help = await runner("node", [entry, "--help"]);
  if (!help.includes("upgrade"))
    throw new Error(
      `The CLI at ${directory} printed help without the upgrade command, so the health check failed. ${reinstall}`,
    );
}

/** Stage in the same filesystem and retain the original directory until health passes. */
export async function installUpgrade(
  current: string,
  latest: string,
  runner: UpgradeRunner = run,
): Promise<{ status: "upgraded"; current: string; latest: string }> {
  if (!isReleaseVersion(current) || !isReleaseVersion(latest)) {
    throw new Error(
      "Upgrade requires stable release versions (like 1.2.3). Run `stack upgrade` to check the latest published release.",
    );
  }
  const root = await runner("npm", ["root", "--global"]);
  if (!absoluteInstallRoot(root))
    throw new Error(
      "npm did not return an absolute global root. Run `npm root --global` to see what npm reports, fix your npm config, then retry.",
    );
  const target = join(root, PACKAGE);
  const notGlobal = new Error(
    "Applying upgrades requires an npm global install, not a linked or Homebrew/bun copy. Run `npm install --global @ashlr/stack@latest` to switch to one.",
  );
  // A missing directory (stack came from bun, brew, or npx) is the same answer.
  if (!(await lstat(target).catch(() => undefined))?.isDirectory()) throw notGlobal;
  const prefix = await runner("npm", ["prefix", "--global"]);
  if (!absoluteInstallRoot(prefix))
    throw new Error(
      "npm did not return an absolute global prefix. Run `npm prefix --global` to see what npm reports, fix your npm config, then retry.",
    );
  if (
    (await realpath(join(prefix, "bin/stack")).catch(() => undefined)) !==
    join(await realpath(target), "dist/index.js")
  ) {
    throw new Error(
      "The npm stack launcher does not point to this installation. Upgrade the copy you run with its own installer, or run `npm install --global @ashlr/stack@latest`.",
    );
  }
  const lock = join(dirname(target), ".stack-upgrade-lock");
  try {
    await mkdir(lock);
  } catch {
    throw new Error(
      `Cannot acquire upgrade lock at ${lock}. Another upgrade may be running; if not, run \`rm -r ${lock}\` and retry \`stack upgrade\`.`,
    );
  }
  let workspace: string | undefined;
  let retainBackup = false;
  try {
    await health(target, current, runner);
    workspace = await mkdtemp(join(dirname(target), ".stack-upgrade-"));
    await runner("npm", [
      "install",
      "--global",
      "--prefix",
      workspace,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      `${PACKAGE}@${latest}`,
    ]);
    const candidate = join(workspace, "lib/node_modules", PACKAGE);
    await health(candidate, latest, runner);
    const backup = join(workspace, "previous");
    await rename(target, backup);
    try {
      await rename(candidate, target);
      await health(target, latest, runner);
    } catch {
      try {
        await rm(target, { recursive: true, force: true });
        await rename(backup, target);
        await health(target, current, runner);
      } catch {
        retainBackup = true;
        throw new Error(
          `Upgrade failed and recovery needs attention. Retained recovery files at ${workspace} (the previous version is in its \`previous\` folder). Run \`npm install --global @ashlr/stack@latest\` to reinstall, then delete that folder.`,
        );
      }
      throw new Error(
        "Upgrade failed its health check; the previous version was restored and verified. Retry `stack upgrade` later, or run `npm install --global @ashlr/stack@latest`.",
      );
    }
    return { status: "upgraded", current, latest };
  } finally {
    if (workspace && !retainBackup) await rm(workspace, { recursive: true, force: true });
    await rm(lock, { recursive: true, force: true });
  }
}
