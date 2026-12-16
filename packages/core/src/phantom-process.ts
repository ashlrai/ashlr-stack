import {
  constants,
  accessSync,
  closeSync,
  existsSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import * as nodePath from "node:path";
import { PhantomNotInstalledError, StackError } from "./errors.ts";

/** Canonical directory, so a spawn cwd and a later realpath compare name the same place. */
export function nativeCwd(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** True when the first two bytes are `#!`; false on any read failure. */
export function fileStartsWithShebang(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(2);
    const n = readSync(fd, buf, 0, 2, 0);
    return n === 2 && buf.toString() === "#!";
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function pathApi(platform: NodeJS.Platform) {
  return platform === "win32" ? nodePath.win32 : nodePath.posix;
}

// Keep runtime, terminal and vault-location settings, plus Phantom's explicit
// vault unlock input. Never forward arbitrary provider credentials or loader hooks.
const ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "USERPROFILE",
  "SystemRoot",
  "APPDATA",
  "LOCALAPPDATA",
  "PATHEXT",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "NO_COLOR",
  "PHANTOM_VAULT_PASSPHRASE",
] as const;

/**
 * Copy `keys` that are set in `source` into a fresh env — the allowlist filter
 * every child-process launch here shares. `omitEmpty` also drops empty-string
 * values for callers that treat a present-but-empty var as unset.
 */
export function pickEnv(
  source: NodeJS.ProcessEnv,
  keys: readonly string[],
  opts: { omitEmpty?: boolean } = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of keys) {
    const value = source[key];
    if (value === undefined || (opts.omitEmpty && value === "")) continue;
    env[key] = value;
  }
  return env;
}

export function phantomEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env = pickEnv(source, ENV_KEYS);
  if (process.platform === "win32") {
    // Windows environment names are case insensitive. Emit one canonical key.
    for (const key of ENV_KEYS) {
      const alias = Object.keys(source).find((name) => name.toLowerCase() === key.toLowerCase());
      if (alias !== undefined && source[alias] !== undefined) env[key] = source[alias];
    }
  }
  // Normalize PATH while the caller's cwd is still unambiguous: after spawn
  // applies the operation cwd, a relative entry would resolve inside that
  // project. Empty entries (an implicit current directory) are dropped, not
  // resolved anywhere.
  if (env.PATH !== undefined) {
    const pathApiForHost = pathApi(process.platform);
    env.PATH = env.PATH.split(pathApiForHost.delimiter)
      .filter((entry) => entry !== "")
      .map((entry) => pathApiForHost.resolve(entry))
      .join(pathApiForHost.delimiter);
  }
  return env;
}

/** Names PATHEXT would try for `phantom` on Windows, in PATHEXT order. */
function phantomBinaryNames(platform: NodeJS.Platform, pathext = ".COM;.EXE;.BAT;.CMD"): string[] {
  if (platform !== "win32") return ["phantom"];
  // A shebang `phantom` is the direct program. It comes before PATHEXT so
  // phantom.cmd does not wrap it in cmd.exe and hide the script's exit.
  const names: string[] = ["phantom"];
  for (const raw of pathext.split(";")) {
    const ext = raw.trim();
    if (!ext) continue;
    const suffix = ext.startsWith(".") ? ext : `.${ext}`;
    names.push(`phantom${suffix}`);
  }
  return names;
}

/**
 * Absolute paths PATHEXT lookup would try. Windows uses `path.win32` (backslash
 * and `;`) even when this function is evaluated on another operating system.
 */
export function phantomLookupPaths(
  env: NodeJS.ProcessEnv,
  cwd = process.cwd(),
  platform: NodeJS.Platform = process.platform,
): string[] {
  const paths = pathApi(platform);
  const names = phantomBinaryNames(platform, env.PATHEXT);
  const out: string[] = [];
  for (const dir of (env.PATH ?? "").split(paths.delimiter)) {
    if (!dir) continue;
    for (const name of names) out.push(paths.resolve(cwd, dir, name));
  }
  return out;
}

/** Resolve before spawn changes cwd; do not search an implicit current directory. */
export function resolvePhantomBinary(
  env: NodeJS.ProcessEnv,
  cwd = process.cwd(),
  platform: NodeJS.Platform = process.platform,
): string {
  for (const candidate of phantomLookupPaths(env, cwd, platform)) {
    const found = existingPhantom(candidate, platform);
    if (found) return found;
  }
  throw new PhantomNotInstalledError();
}

/** PATHEXT lookup is case-insensitive. Return the directory entry's own spelling. */
function existingPhantom(candidate: string, platform: NodeJS.Platform): string | undefined {
  try {
    if (!statSync(candidate).isFile()) return undefined;
    if (platform !== "win32") {
      accessSync(candidate, constants.X_OK);
      return candidate;
    }
    if (nodePath.extname(candidate) === "" && !fileStartsWithShebang(candidate)) return undefined;
    const dir = nodePath.dirname(candidate);
    const base = nodePath.basename(candidate);
    const found = readdirSync(dir).find((entry) => entry.toLowerCase() === base.toLowerCase());
    return found ? nodePath.join(dir, found) : candidate;
  } catch {
    return undefined;
  }
}

/**
 * Git bash for running extensionless scripts on Windows. The MCP server calls
 * this too (its local copy drifted); keep the full Program Files search here.
 */
export function windowsGitBash(): string | undefined {
  const roots = [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    "C:\\Program Files",
    "C:\\Program Files (x86)",
  ];
  for (const root of roots) {
    if (!root) continue;
    const candidate = nodePath.win32.join(root, "Git", "bin", "bash.exe");
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

const BAT_UNQUOTED = new Set("#$*+-./:?@_\\".split(""));

function batCharNeedsQuotes(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  if (code < 32 || code === 127) return true;
  if (code >= 128) return false;
  const digit = char >= "0" && char <= "9";
  const upper = char >= "A" && char <= "Z";
  const lower = char >= "a" && char <= "z";
  return !(digit || upper || lower || BAT_UNQUOTED.has(char));
}

function quoteBatArg(arg: string): string {
  const quote = arg.length === 0 || arg.endsWith("\\") || [...arg].some(batCharNeedsQuotes);
  let out = quote ? '"' : "";
  let backslashes = 0;
  for (const char of arg) {
    if (char === "\\") {
      backslashes += 1;
      out += char;
      continue;
    }
    if (char === '"') {
      out += "\\".repeat(backslashes);
      out += '"';
    } else if (char === "%") {
      // Zero-length %cd:~,% so cmd expands nothing and cannot pair this %
      // with a later one. This is the batch-argument guard from Rust std.
      out += "%%cd:~,";
    }
    backslashes = 0;
    out += char;
  }
  if (quote) {
    out += "\\".repeat(backslashes);
    out += '"';
  }
  return out;
}

function rejectBatchText(value: string, label: string): void {
  if (value.includes("\0") || value.includes("\r") || value.includes("\n")) {
    throw new StackError(
      "PHANTOM_EXEC_FAILED",
      `${label} contains a character cmd.exe cannot pass literally`,
    );
  }
}

/** Command line for a .cmd/.bat phantom. Arguments stay quoted; cmd.exe is not `shell: true`. */
export function windowsBatchCommandLine(script: string, args: readonly string[]): string {
  rejectBatchText(script, "phantom batch path");
  if (
    script.includes('"') ||
    script.includes("^") ||
    script.includes("%") ||
    script.endsWith("\\")
  ) {
    throw new StackError(
      "PHANTOM_EXEC_FAILED",
      "phantom batch path contains a quote, caret, percent, or a trailing backslash",
    );
  }
  for (const arg of args) rejectBatchText(arg, "phantom argument");
  const inner = [`"${script}"`, ...args.map(quoteBatArg)].join(" ");
  return `cmd.exe /e:ON /v:OFF /d /c "${inner}"`;
}

function windowsBatchArgv(
  script: string,
  args: readonly string[],
): { file: string; args: string[] } {
  const line = windowsBatchCommandLine(script, args);
  const command = line.slice("cmd.exe /e:ON /v:OFF /d /c ".length);
  const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!root) {
    throw new StackError(
      "PHANTOM_EXEC_FAILED",
      "SystemRoot is unset, so cmd.exe cannot be resolved",
    );
  }
  const file = `${root}\\System32\\cmd.exe`;
  return { file, args: ["/e:ON", "/v:OFF", "/d", "/c", command] };
}

export function phantomSpawnTarget(
  binary: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): { file: string; args: string[]; windowsVerbatimArguments?: true } {
  if (platform === "win32" && /\.(?:cmd|bat)$/i.test(binary)) {
    return { ...windowsBatchArgv(binary, args), windowsVerbatimArguments: true };
  }
  return { file: binary, args: [...args] };
}

/**
 * CreateProcess will not run a shebang. Dispatch to the interpreter the
 * script names, or to Git bash for a shell script. Callers that stub spawn
 * keep the original argv; only a real launch uses this.
 */
export function windowsScriptLaunch(
  script: string,
  args: readonly string[],
): { file: string; args: string[]; windowsVerbatimArguments?: true } | undefined {
  if (process.platform !== "win32") return undefined;
  if (/\.(?:exe|com)$/i.test(script)) return undefined;
  if (/\.(?:cmd|bat)$/i.test(script)) {
    return { ...windowsBatchArgv(script, args), windowsVerbatimArguments: true };
  }
  const host = shebangHost(script);
  if (!host) return undefined;
  return { file: host.file, args: [...host.prefix, script, ...args] };
}

/** First PATH hit for a bare command. An extensionless shebang comes before PATHEXT. */
export function resolvePathCommand(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (command.includes("/") || command.includes("\\")) return command;
  const paths = pathApi(process.platform);
  const names =
    process.platform === "win32"
      ? [command, ...pathextSuffixes(env.PATHEXT).map((ext) => `${command}${ext}`)]
      : [command];
  for (const dir of (env.PATH ?? env.Path ?? "").split(paths.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = paths.resolve(dir, name);
      try {
        if (!statSync(candidate).isFile()) continue;
        // A shell skips a non-executable file and keeps searching PATH; so
        // must we, or the spawn fails with EACCES while a real install sits
        // later on PATH. Windows has no execute bit (PATHEXT decides).
        if (process.platform !== "win32") accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        // Keep looking.
      }
    }
  }
  return undefined;
}

function pathextSuffixes(pathext = ".COM;.EXE;.BAT;.CMD"): string[] {
  const out: string[] = [];
  for (const raw of pathext.split(";")) {
    const ext = raw.trim();
    if (!ext) continue;
    out.push(ext.startsWith(".") ? ext : `.${ext}`);
  }
  return out;
}

function readShebang(file: string): string[] | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(256);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const line = buf.subarray(0, n).toString("utf8").split(/\r?\n/, 1)[0] ?? "";
    if (!line.startsWith("#!")) return undefined;
    const parts = line
      .slice(2)
      .trim()
      .split(/\s+/)
      .filter((part) => part.length > 0);
    return parts.length > 0 ? parts : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function shebangHost(file: string): { file: string; prefix: string[] } | undefined {
  const parts = readShebang(file);
  if (!parts) return undefined;
  const [command, ...rest] = parts;
  if (!command) return undefined;
  if (command === "/usr/bin/env" || command === "/bin/env") {
    const name = rest.find((part) => part !== "-S" && !part.startsWith("-"));
    const resolved = name ? resolvePathCommand(name) : undefined;
    if (resolved) return { file: resolved, prefix: [] };
  }
  if (existsSync(command)) return { file: command, prefix: rest };
  const bash = windowsGitBash();
  if (bash) return { file: bash, prefix: [] };
  return undefined;
}
