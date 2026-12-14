import { delimiter } from "node:path";

/** Path form a POSIX shell on this OS can open. Git bash wants /c/Users form. */
export function shPath(path: string): string {
  if (process.platform !== "win32") return path;
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(path);
  if (!match?.[1] || match[2] == null) return path.replaceAll("\\", "/");
  return `/${match[1].toLowerCase()}/${match[2].replaceAll("\\", "/")}`;
}

/** Launcher that runs the CLI from source. On Windows, Git bash executes it. */
export function bunLauncherScript(execPath: string, cliSrc: string, prelude = ""): string {
  const head = prelude ? `${prelude}\n` : "";
  return `#!/bin/sh\n${head}exec "${shPath(execPath)}" "${shPath(cliSrc)}" "$@"\n`;
}

/**
 * PATH for an MCP test server. Linux keeps the narrow /usr/bin:/bin tail.
 * Windows keeps the runner PATH so Git bash and system tools resolve, with
 * the fixture directories first.
 */
export function toolPath(dirs: readonly string[]): string {
  const tail =
    process.platform === "win32" ? (process.env.PATH ?? "") : ["/usr/bin", "/bin"].join(delimiter);
  return [...dirs, tail].filter(Boolean).join(delimiter);
}
