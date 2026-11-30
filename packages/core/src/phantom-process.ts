import { constants, accessSync, statSync } from "node:fs";
import * as nodePath from "node:path";
import { PhantomNotInstalledError, StackError } from "./errors.ts";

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

export function phantomEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ENV_KEYS) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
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
export function phantomBinaryNames(
  platform: NodeJS.Platform,
  pathext = ".COM;.EXE;.BAT;.CMD",
): string[] {
  if (platform !== "win32") return ["phantom"];
  const names: string[] = [];
  for (const raw of pathext.split(";")) {
    const ext = raw.trim();
    if (!ext) continue;
    const suffix = ext.startsWith(".") ? ext : `.${ext}`;
    names.push(`phantom${suffix}`);
  }
  return names.length > 0 ? names : ["phantom.exe"];
}

/** `.cmd` and `.bat` shims do not start with CreateProcess. They need a shell. */
export function commandNeedsWindowsShell(
  file: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "win32" && /\.(cmd|bat)$/i.test(file);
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
    try {
      if (!statSync(candidate).isFile()) continue;
      // Windows script shims have no Unix execute bit. PATHEXT is the lookup.
      if (platform !== "win32") accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Missing or non-executable entries do not shadow a later installation.
    }
  }
  throw new PhantomNotInstalledError();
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

export function windowsBatchArgv(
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
