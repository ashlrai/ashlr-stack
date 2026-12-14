import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

const PHANTOM_FILES = ["phantom", "phantom.exe", "phantom.cmd", "phantom.bat", "phantom.com"];

/**
 * PATH for a fixture CLI. Unix keeps the isolated /usr/bin:/bin tail.
 * Windows keeps the host PATH so Git bash and cmd stay reachable, and drops
 * directories that already contain Phantom so a developer install cannot
 * shadow the fixture.
 */
export function fixturePath(lead: readonly string[]): string {
  if (process.platform !== "win32") return [...lead, "/usr/bin", "/bin"].join(":");
  const host = (process.env.Path ?? process.env.PATH ?? "").split(";").filter((dir) => {
    if (!dir) return false;
    return !PHANTOM_FILES.some((name) => existsSync(join(dir, name)));
  });
  return [...lead, ...host].join(delimiter);
}

export function withFixturePath(
  env: NodeJS.ProcessEnv,
  lead: readonly string[],
): NodeJS.ProcessEnv {
  const path = fixturePath(lead);
  return { ...env, PATH: path, Path: path };
}
