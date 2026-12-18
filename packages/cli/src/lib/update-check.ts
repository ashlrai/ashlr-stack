import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readJsonFile } from "@ashlr/stack-core/json-file";
import { stackConfigDir } from "@ashlr/stack-core/paths";
import pc from "picocolors";

const REGISTRY_URL = "https://registry.npmjs.org/@ashlr/stack/latest";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const FETCH_TIMEOUT_MS = 1500;
// A failed check is retried after this long, not on every command.
const RETRY_AFTER_FAILURE_MS = 60 * 60 * 1000;
/**
 * How long a finished command waits for a check still in flight before it
 * abandons it. Without a cap, a slow registry held every interactive command
 * open for up to FETCH_TIMEOUT_MS after it had printed its output.
 */
export const UPDATE_GRACE_MS = 300;

interface CacheEntry {
  lastChecked: string;
  latest: string;
}

export function shouldCheck(): boolean {
  if (process.env.STACK_NO_UPDATE_CHECK === "1") return false;
  if (process.env.CI === "1" || process.env.CI === "true") return false;
  if (!process.stderr.isTTY) return false;
  return true;
}

/** Split a semver string into its numeric core and whether it is a prerelease. */
function parseVersion(v: string): { core: number[]; pre: boolean } {
  const [core = "", ...rest] = v
    .replace(/^[^0-9]*/, "") // strip leading 'v' or similar
    .replace(/\+.*$/, "") // build metadata never affects precedence
    .split("-");
  return { core: core.split(".").map((s) => Number.parseInt(s, 10) || 0), pre: rest.length > 0 };
}

/** Returns true if `remote` is strictly greater than `current`. */
export function isNewer(current: string, remote: string): boolean {
  const a = parseVersion(current);
  const b = parseVersion(remote);
  const len = Math.max(a.core.length, b.core.length);
  for (let i = 0; i < len; i++) {
    const ai = a.core[i] ?? 0;
    const bi = b.core[i] ?? 0;
    if (bi > ai) return true;
    if (bi < ai) return false;
  }
  // Same numbers: a prerelease build is older than the release it leads up to.
  return a.pre && !b.pre;
}

async function readCache(file: string): Promise<CacheEntry | null> {
  try {
    return await readJsonFile<CacheEntry>(file);
  } catch {
    return null;
  }
}

async function writeCache(file: string, entry: CacheEntry): Promise<void> {
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(entry), "utf8");
  } catch {
    // non-fatal
  }
}

async function fetchLatestVersion(cancel?: AbortSignal): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  if (cancel?.aborted) controller.abort();
  else cancel?.addEventListener("abort", () => controller.abort(), { once: true });
  try {
    const res = await fetch(REGISTRY_URL, { signal: controller.signal });
    if (!res.ok) return null;
    const json = (await res.json()) as { version?: string };
    return typeof json.version === "string" ? json.version : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Public API. `cancel` abandons a request still in flight (the caller aborts it
 * once the command has finished). Pass `_cacheFile` only in tests to override
 * the default path.
 */
export async function checkForUpdate(
  currentVersion: string,
  _cacheFile?: string,
  cancel?: AbortSignal,
): Promise<void> {
  if (!shouldCheck()) return;

  const file = _cacheFile ?? join(stackConfigDir(), "update-check.json");

  try {
    let latest: string | null = null;

    const cache = await readCache(file);
    const now = Date.now();

    if (cache && now - new Date(cache.lastChecked).getTime() < CACHE_TTL_MS) {
      latest = cache.latest;
    } else {
      latest = await fetchLatestVersion(cancel);
      if (latest !== null) {
        await writeCache(file, { lastChecked: new Date().toISOString(), latest });
      } else {
        // Offline, blocked or abandoned: keep what we knew and try again in an
        // hour (a back-dated stamp) instead of paying for a doomed request on
        // every command.
        latest = cache?.latest ?? null;
        await writeCache(file, {
          lastChecked: new Date(now - CACHE_TTL_MS + RETRY_AFTER_FAILURE_MS).toISOString(),
          latest: latest ?? currentVersion,
        });
      }
    }

    if (latest !== null && isNewer(currentVersion, latest)) {
      process.stderr.write(
        pc.dim(
          pc.yellow(`  stack ${currentVersion} → ${latest} available · npm i -g @ashlr/stack\n`),
        ),
      );
    }
  } catch {
    // never throw
  }
}
