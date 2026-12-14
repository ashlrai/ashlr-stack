import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, posix, win32 } from "node:path";

export function compileTarget(platform, arch) {
  const cpu = arch === "arm64" || arch === "aarch64" ? "arm64" : arch === "x64" || arch === "x86_64" ? "x64" : "";
  if (!cpu) return "";
  if (platform === "linux") return `bun-linux-${cpu}`;
  if (platform === "darwin") return `bun-darwin-${cpu}`;
  if (platform === "win32") return `bun-windows-${cpu}`;
  return "";
}

export function parseSha256Line(text) {
  const field = text.trim().split(/\s+/)[0] ?? "";
  return /^[a-fA-F0-9]{64}$/.test(field) ? field.toLowerCase() : "";
}

export function sha256Bytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

const LATEST_RELEASE_API = "https://api.github.com/repos/ashlrai/ashlr-stack/releases/latest";

/**
 * Asset names from a GitHub latest-release response.
 * A non-zero status, unreadable JSON, or a missing name is not a usable list.
 */
export function parseLatestReleaseListing(status, stdout) {
  if (status !== 0) return { ok: false };
  let body;
  try {
    body = JSON.parse(stdout);
  } catch {
    return { ok: false };
  }
  if (!body || typeof body !== "object" || !Array.isArray(body.assets)) return { ok: false };
  const names = [];
  for (const asset of body.assets) {
    if (!asset || typeof asset !== "object" || typeof asset.name !== "string" || asset.name.length === 0) {
      return { ok: false };
    }
    names.push(asset.name);
  }
  return { ok: true, names };
}

/**
 * Skip only when this platform's binary and checksum are both absent.
 * Every other listing, including an unreadable one, stays fail closed.
 */
export function releaseListingPlan(listing, asset) {
  if (!listing || listing.ok !== true || !Array.isArray(listing.names)) {
    return { action: "fail", message: "::error::could not read the latest release asset list" };
  }
  const checksum = `${asset}.sha256`;
  const hasBinary = listing.names.includes(asset);
  const hasChecksum = listing.names.includes(checksum);
  if (!hasBinary && !hasChecksum) {
    return {
      action: "skip",
      message: `::notice::the latest release predates this platform's asset (${asset})`,
    };
  }
  if (!hasChecksum) {
    return {
      action: "fail",
      message: "::error::release checksum is missing; refusing to download the binary",
    };
  }
  return { action: "verify", message: "" };
}

/** First present GH_TOKEN or GITHUB_TOKEN, or "" when neither is set. Null when the value is unsafe to send. */
function githubReadToken(env) {
  for (const key of ["GH_TOKEN", "GITHUB_TOKEN"]) {
    const value = env[key];
    if (value == null || value === "") continue;
    if (typeof value !== "string" || !/^[A-Za-z0-9._-]+$/.test(value)) return null;
    return value;
  }
  return "";
}

function writeCurlHeaders(dir, token) {
  const lines = [
    "Accept: application/vnd.github+json",
    "User-Agent: ashlr-stack-ci-install-smoke",
    "X-GitHub-Api-Version: 2022-11-28",
  ];
  if (token) lines.push(`Authorization: Bearer ${token}`);
  const path = join(dir, "headers");
  writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o600 });
  return path;
}

function readLatestReleaseListing(dir) {
  const token = githubReadToken(process.env);
  if (token == null) return { ok: false };
  const bodyPath = join(dir, "release.json");
  const result = spawnSync(
    "curl",
    [
      "--proto",
      "=https",
      "--tlsv1.2",
      "--fail",
      "--location",
      "--silent",
      "--show-error",
      "--header",
      `@${writeCurlHeaders(dir, token)}`,
      "--output",
      bodyPath,
      LATEST_RELEASE_API,
    ],
    { stdio: "inherit" },
  );
  let stdout = "";
  try {
    stdout = readFileSync(bodyPath, "utf8");
  } catch {
    stdout = "";
  }
  return parseLatestReleaseListing(result.status === 0 ? 0 : 1, stdout);
}

export function releaseAsset(platform, arch) {
  const target = compileTarget(platform, arch);
  if (!target) return "";
  const name = target.replace(/^bun-/, "stack-");
  return platform === "win32" ? `${name}.exe` : name;
}

export function commitInstallPath(platform, home) {
  // The platform argument selects the separator. Host path.join on Windows
  // rewrites "/home/runner" to "\home\runner\.ashlr\bin\stack".
  const paths = platform === "win32" ? win32 : posix;
  if (platform === "win32") return paths.join(home, ".local", "bin", "stack.exe");
  return paths.join(home, ".ashlr", "bin", "stack");
}

function run(command, args, env) {
  const result = spawnSync(command, args, { stdio: "inherit", env });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function withPath(dirs) {
  const key = process.platform === "win32" ? "Path" : "PATH";
  const current = process.env[key] ?? process.env.PATH ?? "";
  const path = [...dirs, current].filter(Boolean).join(delimiter);
  return { ...process.env, PATH: path, Path: path };
}

function assertProviders(env) {
  run("stack", ["providers", "--json"], env);
}

function curlTo(url, dest) {
  return spawnSync(
    "curl",
    ["--proto", "=https", "--tlsv1.2", "--fail", "--location", "--silent", "--show-error", "--output", dest, url],
    { stdio: "inherit" },
  );
}

function installVerifiedRelease(home) {
  const asset = releaseAsset(process.platform, process.arch);
  if (!asset) {
    console.error(`::error::no release asset for ${process.platform}/${process.arch}`);
    process.exit(1);
  }
  const base = `https://github.com/ashlrai/ashlr-stack/releases/latest/download/${asset}`;
  const dir = mkdtempSync(join(tmpdir(), "stack-release-"));
  const shaPath = join(dir, "asset.sha256");
  const binPath = join(dir, "asset.bin");
  let exitCode = 0;
  const refuse = (message) => {
    console.error(message);
    exitCode = 1;
  };
  try {
    const plan = releaseListingPlan(readLatestReleaseListing(dir), asset);
    if (plan.action === "skip") {
      console.log(plan.message);
      return;
    }
    if (plan.action !== "verify") {
      refuse(plan.message);
      return;
    }
    const sha = curlTo(`${base}.sha256`, shaPath);
    if (sha.status !== 0) {
      refuse("::error::release checksum is missing; refusing to download the binary");
      return;
    }
    const expected = parseSha256Line(readFileSync(shaPath, "utf8"));
    if (!expected) {
      refuse("::error::release checksum is not a sha256; refusing to download the binary");
      return;
    }
    const bin = curlTo(base, binPath);
    if (bin.status !== 0) {
      refuse("::error::release binary download failed");
      return;
    }
    const actual = sha256Bytes(readFileSync(binPath));
    if (actual !== expected) {
      refuse("::error::release checksum mismatch; refusing to run the binary");
      return;
    }
    const outfile = commitInstallPath(process.platform, home);
    mkdirSync(dirname(outfile), { recursive: true });
    copyFileSync(binPath, outfile);
    if (process.platform !== "win32") chmodSync(outfile, 0o755);
    const providers = spawnSync("stack", ["providers", "--json"], {
      stdio: "inherit",
      env: withPath([dirname(outfile)]),
    });
    if (providers.status !== 0) exitCode = providers.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (exitCode !== 0) process.exit(exitCode);
}

function main() {
  const mode = process.argv[2];
  const home = homedir();
  if (mode === "commit") {
    const target = compileTarget(process.platform, process.arch);
    if (!target) {
      console.error(`::error::no compile target for ${process.platform}/${process.arch}`);
      process.exit(1);
    }
    const outfile = commitInstallPath(process.platform, home);
    mkdirSync(dirname(outfile), { recursive: true });
    run("bun", ["build", "packages/cli/src/index.ts", "--compile", `--target=${target}`, `--outfile=${outfile}`]);
    if (process.platform !== "win32") chmodSync(outfile, 0o755);
    assertProviders(withPath([dirname(outfile)]));
  } else if (mode === "release") {
    installVerifiedRelease(home);
  } else {
    console.error("::error::usage: ci-install-smoke.mjs commit|release");
    process.exit(1);
  }
}

if (process.argv[1]?.endsWith("ci-install-smoke.mjs")) main();
