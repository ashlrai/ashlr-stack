import { spawn } from "node:child_process";
import { platform } from "node:os";

/**
 * The program that opens `url` in the default browser. On Windows `start` is
 * a cmd.exe builtin, not an executable, so it cannot be spawned directly;
 * `rundll32 url.dll,FileProtocolHandler` takes the URL as one argument with
 * no shell parsing of `&` and friends.
 */
export function openerFor(os: NodeJS.Platform, url: string): [string, string[]] {
  if (os === "darwin") return ["open", [url]];
  if (os === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", url]];
  return ["xdg-open", [url]];
}

/** Spawn a detached opener; resolves false instead of throwing when it can't start. */
export function openBrowser(url: string): Promise<boolean> {
  const [cmd, args] = openerFor(platform(), url);
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { stdio: "ignore", detached: true });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}
