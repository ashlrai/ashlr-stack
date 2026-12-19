import { execFile } from "node:child_process";
import {
  phantomSpawnTarget,
  resolvePathCommand,
  windowsScriptLaunch,
} from "../../../core/src/phantom-process.ts";
import { envelope, worst } from "./doctor-envelope.ts";

export const DOCTOR_REPOS = [
  "ashlr-stack",
  "phantom",
  "phantom-secrets",
  "locus",
  "lexicon",
  "ashlr-md",
  "ashlr-plugin",
].map((name) => `ashlrai/${name}`);
const REPO_TIMEOUT_MS = 5000;
export type GhRunner = (args: string[], signal: AbortSignal) => Promise<string>;

/**
 * `gh` routed through `locus exec` — the fleet collectors' runner, which
 * reaches GitHub with the fleet's gh identity. The caller's AbortSignal is the
 * real deadline; `timeoutMs` and `maxBuffer` are execFile's backstops.
 */
export function locusGh(options: { timeoutMs?: number; maxBuffer?: number } = {}): GhRunner {
  const { timeoutMs = 10_000, maxBuffer = 4 * 1024 * 1024 } = options;
  return (args, signal) =>
    new Promise((resolve, reject) => {
      execFile(
        "locus",
        ["exec", "--", "gh", ...args],
        { signal, timeout: timeoutMs, maxBuffer },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
    });
}

export const runGh: GhRunner = (args, signal) =>
  new Promise((resolvePromise, reject) => {
    const binary = resolvePathCommand("gh");
    if (!binary) {
      reject(Object.assign(new Error("gh not found"), { code: "ENOENT" }));
      return;
    }
    const planned = phantomSpawnTarget(binary, args);
    const target = windowsScriptLaunch(planned.file, planned.args) ?? planned;
    execFile(
      target.file,
      target.args,
      {
        signal,
        timeout: REPO_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        ...(target.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      },
      (err, stdout) => {
        if (err) reject(err);
        else resolvePromise(stdout);
      },
    );
  });

/**
 * Why a report came back with no GitHub data for any repository, and the
 * command that fixes it. The collectors swallow every `gh` failure (its stderr
 * can carry tokens and URLs), so a report of all "unavailable" rows gave no
 * reason. This looks only at PATH, so it adds no subprocess and echoes nothing.
 * `via` is how the report reaches GitHub: the fleet reports go through
 * `locus exec -- gh` (Locus finds `gh` itself, so only `locus` is looked up),
 * `stack doctor --repos` runs `gh` directly.
 */
export function githubUnavailableFix(
  via: "locus" | "gh",
  onPath: (command: string) => boolean = (command) => resolvePathCommand(command) !== undefined,
): string {
  const head = "GitHub data is unavailable for every repository";
  if (via === "locus" && !onPath("locus"))
    return `${head}: this report reaches GitHub through \`locus exec -- gh\`, and \`locus\` is not on PATH. Install it with \`stack doctor --ecosystem --install --apply locus\`, then retry.`;
  if (via === "gh" && !onPath("gh"))
    return `${head}: the GitHub CLI (\`gh\`) is not on PATH. Install it from https://cli.github.com, sign in with \`gh auth login\`, then retry.`;
  const gh = via === "locus" ? "locus exec -- gh" : "gh";
  return `${head}: \`${gh}\` failed or timed out (offline, signed out, or no access to the ashlrai repositories). Run \`${gh} auth status\` to see which, then retry.`;
}

/**
 * Print `githubUnavailableFix` on stderr when no repository has data. Stdout
 * (the report, often JSON) is untouched, and a partly available report stays
 * quiet: one bad repository is that repository's data, not the setup.
 */
export function warnIfGithubUnavailable(unavailable: boolean[], via: "locus" | "gh"): void {
  if (unavailable.length > 0 && unavailable.every(Boolean))
    process.stderr.write(`${githubUnavailableFix(via)}\n`);
}

/** One deadline per repo, shared by metadata and workflow queries. Never expose gh stderr. */
export async function checkRepos(runner: GhRunner = runGh, timeoutMs = REPO_TIMEOUT_MS) {
  const repos = await Promise.all(
    DOCTOR_REPOS.map(async (repo) => {
      const signal = AbortSignal.timeout(timeoutMs);
      const result = {
        repo,
        default_branch: null as string | null,
        open_pr_count: null as number | null,
        ci_conclusion: null as string | null,
        status: "warn" as "ok" | "warn" | "fail",
        detail: "",
      };
      try {
        const query = `query { repository(owner:"ashlrai",name:"${repo.split("/")[1]}") { defaultBranchRef { name } pullRequests(states:OPEN) { totalCount } } }`;
        const metadata = JSON.parse(
          await runner(["api", "graphql", "-f", `query=${query}`], signal),
        );
        const data = metadata.data?.repository;
        if (
          metadata.errors ||
          typeof data?.defaultBranchRef?.name !== "string" ||
          !Number.isSafeInteger(data?.pullRequests?.totalCount) ||
          data.pullRequests.totalCount < 0
        )
          throw new Error();
        result.default_branch = data.defaultBranchRef.name;
        result.open_pr_count = data.pullRequests.totalCount;
        const runs = JSON.parse(
          await runner(
            [
              "run",
              "list",
              "--repo",
              repo,
              "--branch",
              result.default_branch!,
              "--limit",
              "1",
              "--json",
              "status,conclusion",
            ],
            signal,
          ),
        );
        if (!Array.isArray(runs)) throw new Error();
        const run = runs[0];
        if (!run) result.detail = "no default-branch workflow runs";
        else if (run.status !== "completed")
          result.detail = "latest default-branch workflow is pending";
        else {
          if (typeof run.conclusion !== "string" || !run.conclusion) throw new Error();
          result.ci_conclusion = run.conclusion;
          result.status =
            run.conclusion === "success"
              ? "ok"
              : ["failure", "timed_out", "action_required", "startup_failure"].includes(
                    run.conclusion,
                  )
                ? "fail"
                : "warn";
          result.detail = `latest default-branch workflow: ${run.conclusion}`;
        }
      } catch {
        result.detail = signal.aborted
          ? "repository check timed out"
          : "GitHub unavailable (offline, unauthenticated, or invalid response)";
      }
      return result;
    }),
  );
  const checks = repos.map((r) => ({
    id: `repo-${r.repo.split("/")[1]}`,
    status: r.status,
    summary: `${r.repo}: ${r.detail}`,
  }));
  return envelope({ repos }, worst(checks), "repository-health", checks);
}
