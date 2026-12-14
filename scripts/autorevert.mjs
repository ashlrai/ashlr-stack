#!/usr/bin/env node
// Open a revert pull request when CI Gate fails on a push to main.
//
// The repository GITHUB_TOKEN pushes the branch and opens the pull request.
// GitHub holds the pull_request runs of a pull request opened with that token
// as action_required, so this script then settles it: enable auto-merge
// (the first attempt), approve every pending run on the head sha, wait for
// the required checks, and, if auto-merge has not put the pull request in the
// merge queue, call enqueuePullRequest with the same token and log the
// response. Runs started by workflow_dispatch do not count toward a pull
// request, so none is started.
//
// A selftest mode does the same steps with an empty commit on
// revert/selftest-<run_id> and does not revert main.
//

// Usage: node scripts/autorevert.mjs run
//
// Env:
//   MODE            push | selftest
//   GH_TOKEN        token gh uses (GITHUB_TOKEN is accepted). Never logged.
//   REPO            owner/name (default GITHUB_REPOSITORY)
//   SHA             failing commit on push (default GITHUB_SHA)
//   RUN_ID          numeric run id used for the selftest branch
//   RUN_URL         link to this run, used in the selftest body
//   AUTOREVERT_DELAYS   seconds between CI Gate polls
//   AUTOREVERT_SETTLE_DELAYS   seconds before each approve and enqueue poll
//   GH_BIN GIT_BIN  executables (tests point these at stubs)
//   GITHUB_ACTIONS  must be "true" (tests set it; a laptop shell cannot push)

import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const BOT_MARKER = "Autorevert-By: github-actions[bot]";
export const BOT_NAME = "github-actions[bot]";
export const BOT_EMAIL = "41898282+github-actions[bot]@users.noreply.github.com";
export const SELFTEST_SUBJECT = "chore: autorevert selftest";
export const ROTATION_NOTICE = "rotation required: a revert does not un-leak a key";
export const DEFAULT_DELAYS = "0 20 20 30 30 60 60 60 60 60 90 90 90 90 90 90 120 120";
export const CI_WORKFLOW = "ci.yml";

const SHA_RE = /^[0-9a-f]{40}$/;
const REVERT_REF_RE = /^revert\/(?:[0-9a-f]{40}|selftest-[0-9]{1,20})$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FORBIDDEN_GH = new Set(["--admin", "--force", "-f", "--force-with-lease", "--delete-branch"]);

export function assertSha(sha) {
  if (!SHA_RE.test(sha ?? "")) throw new Error("sha must be 40 lowercase hex characters");
  return sha;
}

export function assertRepo(repo) {
  if (!REPO_RE.test(repo ?? "")) throw new Error("repo must be owner/name");
  return repo;
}

export function revertBranch(sha) {
  return `revert/${assertSha(sha)}`;
}

export function selftestBranch(runId) {
  if (!/^[0-9]{1,20}$/.test(String(runId ?? ""))) throw new Error("selftest run id must be numeric");
  return `revert/selftest-${runId}`;
}

export function assertRevertRef(ref) {
  const branch = String(ref ?? "").replace(/^refs\/heads\//, "");
  if (!REVERT_REF_RE.test(branch)) throw new Error("refusing to push a branch that is not a revert ref");
  return branch;
}

export function pushRefspec(branch) {
  return `HEAD:refs/heads/${assertRevertRef(branch)}`;
}

export function isBotRevertMessage(message) {
  const text = String(message ?? "").replace(/\r\n/g, "\n");
  const subject = text.split("\n", 1)[0] ?? "";
  if (!/^Revert\b/.test(subject)) return false;
  return text.split("\n").some((line) => line.trim() === BOT_MARKER);
}

export function parseDelays(value, max = 40) {
  const parts = String(value ?? "").trim().split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0 || parts.length > max) throw new Error("delay list must have 1 to " + max + " entries");
  return parts.map((part) => {
    if (!/^\d+$/.test(part)) throw new Error("delay must be whole seconds");
    const seconds = Number(part);
    if (seconds > 180) throw new Error("delay exceeds 180 seconds");
    return seconds;
  });
}

export function latestPushRun(payload, sha) {
  const runs = (payload?.workflow_runs ?? []).filter(
    (run) => run?.head_sha === sha && run?.event === "push",
  );
  runs.sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
  return runs[0] ?? null;
}

export function secretScanFailed(jobs) {
  return (jobs ?? []).some((job) => {
    const name = String(job?.name ?? "");
    // The workflow id is secret-scan. The checks API reports the display name.
    if (name !== "secret-scan" && name !== "Secret scan (diff)") return false;
    return job?.status === "completed" && job?.conclusion === "failure";
  });
}

export function interpretGate(run, jobs) {
  const runUrl = safeGitHubUrl(run?.html_url);
  const leaked = secretScanFailed(jobs);
  if (!run) return { state: "missing", runUrl, secretScanFailed: leaked };
  const gateJobs = (jobs ?? []).filter((job) => job?.name === "CI Gate");
  if (gateJobs.length === 0) {
    return { state: run.status === "completed" ? "absent" : "pending", runUrl, secretScanFailed: leaked };
  }
  const gate = gateJobs[gateJobs.length - 1];
  if (gate.status !== "completed") return { state: "pending", runUrl, secretScanFailed: leaked };
  if (gate.conclusion === "success" || gate.conclusion === "failure") {
    return { state: gate.conclusion, runUrl, secretScanFailed: leaked };
  }
  return { state: gate.conclusion || "unknown", runUrl, secretScanFailed: leaked };
}

export function decide({ mode, gate, message, openPr }) {
  if (mode === "selftest") return { action: "selftest", reason: "" };
  if (mode !== "push") return { action: "refuse", reason: "unsupported mode" };
  if (gate === "pending" || gate === "missing") {
    return { action: "wait", reason: "CI Gate has not finished" };
  }
  if (gate !== "failure") return { action: "skip", reason: `CI Gate is ${gate}` };
  if (isBotRevertMessage(message)) return { action: "skip", reason: "failing commit is a bot revert" };
  if (openPr) return { action: "skip", reason: "open revert pull request exists" };
  return { action: "revert", reason: "" };
}

export function hasOpenRevert(prs, branch) {
  return (prs ?? []).some((pr) => pr?.headRefName === branch);
}

export function associatedPullNumbers(pulls) {
  const numbers = [];
  for (const pull of pulls ?? []) {
    if (Number.isInteger(pull?.number) && pull.number > 0) numbers.push(pull.number);
  }
  return [...new Set(numbers)];
}

export function revertTitle(sha) {
  return `Revert ${assertSha(sha)}`;
}

export function revertBody({ sha, runUrl, secretScanFailed: leaked = false }) {
  const link = safeGitHubUrl(runUrl);
  const lines = [
    `CI Gate failed on \`${assertSha(sha)}\`.`,
    "",
    link ? `Failed run: ${link}` : "Failed run: (no run url)",
    "",
    "This pull request reverts that commit through the merge queue. Re-land the change as a new fix pull request.",
  ];
  if (leaked) lines.push("", ROTATION_NOTICE);
  lines.push("", BOT_MARKER, "", `This reverts commit ${sha}.`);
  return lines.join("\n");
}

export function selftestBody({ runId, runUrl }) {
  const branch = selftestBranch(runId);
  const link = safeGitHubUrl(runUrl);
  return [
    `Empty-commit proof for \`${branch}\`.`,
    "",
    link ? `Run: ${link}` : "Run: (no run url)",
    "",
    "This does not revert main. It checks that a pull request opened with the repository token gets its checks approved, runs CI Gate, and enters the merge queue.",
  ].join("\n");
}

export function fixForwardBody({ sha, revertUrl, runUrl }) {
  const failed = safeGitHubUrl(runUrl);
  const revert = safeGitHubUrl(revertUrl);
  const lines = [
    `CI Gate failed on \`${assertSha(sha)}\`${revert ? ` and the commit was reverted in ${revert}` : ""}.`,
    "",
  ];
  if (failed) lines.push(`Failed run: ${failed}`, "");
  lines.push("Re-land the change as a new fix pull request.");
  return lines.join("\n");
}

export function pullNumberFromUrl(url, repo) {
  const match = String(url ?? "").trim().match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/);
  if (!match || match[1] !== assertRepo(repo)) throw new Error("unexpected pull request url");
  return Number(match[2]);
}

export function headFilter(repo, branch) {
  const owner = assertRepo(repo).split("/")[0];
  return `${owner}:${assertRevertRef(branch)}`;
}

export function parentCount(revListLine) {
  const parts = String(revListLine ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0 || !SHA_RE.test(parts[0])) throw new Error("could not read the commit parents");
  return parts.length - 1;
}

export function redact(text, secret) {
  let out = String(text ?? "");
  if (secret) out = out.split(secret).join("***");
  return out
    .replace(/ghs_[A-Za-z0-9_]+/g, "ghs_***")
    .replace(/github_pat_[A-Za-z0-9_]+/g, "github_pat_***")
    .replace(/x-access-token:[^@\s]+/gi, "x-access-token:***")
    .replace(/bearer\s+\S+/gi, "bearer ***");
}

export function safeGitHubUrl(value) {
  const url = String(value ?? "").trim();
  if (!url) return "";
  if (!/^https:\/\/github\.com\/[A-Za-z0-9_./=-]+$/.test(url)) return "";
  return url;
}

function assertSafeGh(args) {
  for (const arg of args) {
    if (FORBIDDEN_GH.has(arg)) throw new Error("refusing a forbidden gh flag");
  }
}

export const DEFAULT_SETTLE_DELAYS =
  "0 10 10 10 10 10 15 15 15 15 15 15 30 30 30 30 30 30 30 30 " + Array(30).fill("60").join(" ");
const MAX_ENQUEUE_TRIES = 8;

const PULL_QUERY =
  "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){id state merged headRefOid mergeStateStatus isInMergeQueue isCrossRepository headRefName author{login} mergeQueueEntry{state position}}}}";
const ENQUEUE_MUTATION =
  "mutation($id:ID!){enqueuePullRequest(input:{pullRequestId:$id}){mergeQueueEntry{id state position}}}";

export function pullStateArgs(number, repo) {
  if (!Number.isInteger(number) || number < 1) throw new Error("pull number must be positive");
  const [owner, name] = assertRepo(repo).split("/");
  return ["api", "graphql", "--raw-field", "query=" + PULL_QUERY, "--raw-field", "owner=" + owner, "--raw-field", "name=" + name, "--field", "number=" + number];
}

export function enqueueArgs(pullId) {
  if (!/^[A-Za-z0-9_=-]+$/.test(pullId ?? "")) throw new Error("pull request node id missing");
  return ["api", "graphql", "--raw-field", "query=" + ENQUEUE_MUTATION, "--raw-field", "id=" + pullId];
}

export function headRunsArgs(repo, headSha) {
  return ["api", "repos/" + assertRepo(repo) + "/actions/runs?head_sha=" + assertSha(headSha) + "&per_page=100"];
}

export function approveRunArgs(repo, runId) {
  if (!Number.isInteger(runId) || runId < 1) throw new Error("run id must be a positive integer");
  return ["api", "-X", "POST", "repos/" + assertRepo(repo) + "/actions/runs/" + runId + "/approve"];
}

/**
 * Run ids on headSha that wait for approval: action_required, or status waiting.
 * Only same-repo pull_request runs on a revert/ branch started by github-actions[bot].
 */
export function runsNeedingApproval(payload, headSha, repo) {
  const rows = Array.isArray(payload) ? payload : payload?.workflow_runs;
  if (!Array.isArray(rows) || typeof repo !== "string" || !repo.includes("/")) return [];
  return rows
    .filter(
      (run) =>
        run?.head_sha === headSha &&
        Number.isInteger(run?.id) &&
        (run.status === "waiting" || run.conclusion === "action_required") &&
        isOwnRevertRun(run, repo),
    )
    .map((run) => run.id);
}

function isOwnRevertRun(run, repo) {
  return (
    run.event === "pull_request" &&
    run.head_repository?.full_name === repo &&
    run.repository?.full_name === repo &&
    run.actor?.login === "github-actions[bot]" &&
    /^revert\//.test(run.head_branch ?? "")
  );
}

const BOT_AUTHORS = new Set(["github-actions", "app/github-actions", "github-actions[bot]"]);

/** Why a pull request is not the bot's own same-repo revert pull request, or null. */
export function revertPullMismatch(pull) {
  if (pull.isCrossRepository !== false) return "cross-repository";
  if (!/^revert\//.test(pull.headRefName ?? "")) return "not-revert-branch";
  if (!BOT_AUTHORS.has(pull.author?.login)) return "not-bot-author";
  return null;
}

/**
 * One settle step from the GraphQL pull request: done (merged or queued),
 * stop (closed or conflicting), enqueue (nothing left to wait for), or wait.
 * UNSTABLE is a pull request whose only red checks are not required.
 */
export function settleDecision(pull) {
  if (!pull) return { action: "wait", reason: "pull request not readable" };
  const mismatch = revertPullMismatch(pull);
  if (mismatch) return { action: "stop", reason: mismatch };
  if (pull.merged === true || pull.state === "MERGED") return { action: "done", reason: "merged" };
  if (pull.state === "CLOSED") return { action: "stop", reason: "closed" };
  if (pull.isInMergeQueue === true) return { action: "done", reason: "in-merge-queue" };
  if (pull.mergeStateStatus === "DIRTY") return { action: "stop", reason: "conflicts" };
  if (["CLEAN", "UNSTABLE", "HAS_HOOKS"].includes(pull.mergeStateStatus)) {
    return { action: "enqueue", reason: "checks-green" };
  }
  return { action: "wait", reason: String(pull.mergeStateStatus ?? "unknown").toLowerCase() };
}

export function ghCommandList({ repo, branch, title, body, number }) {
  if (!Number.isInteger(number) || number < 1) throw new Error("pull number must be positive");
  const safeRepo = assertRepo(repo);
  const safeBranch = assertRevertRef(branch);
  const create = ["pr", "create", "--repo", safeRepo, "--base", "main", "--head", safeBranch, "--title", title, "--body", body];
  const merge = [
    "pr", "merge", String(number),
    "--repo", safeRepo,
    "--auto",
    "--squash",
    "--subject", title,
    "--body", body,
  ];
  for (const command of [create, merge]) assertSafeGh(command);
  return { create, merge };
}

function spawn(bin, args, cwd, token) {
  const script = /\.[cm]?js$/.test(bin);
  const result = script
    ? spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", cwd })
    : spawnSync(bin, args, { encoding: "utf8", cwd });
  if (result.error) throw new Error(redact(result.error.message, token));
  return result;
}

function must(result, what, token) {
  if (result.status !== 0) {
    const detail = redact((result.stderr || result.stdout || "").trim(), token);
    throw new Error(`${what} failed${detail ? `: ${detail}` : ""}`);
  }
  return result;
}

function gh(cfg, args) {
  assertSafeGh(args);
  return spawn(cfg.ghBin, args, cfg.cwd, cfg.token);
}

function git(cfg, args) {
  return spawn(cfg.gitBin, ["-c", "commit.gpgsign=false", ...args], cfg.cwd, cfg.token);
}

function ghJson(cfg, args) {
  const result = must(gh(cfg, args), `gh ${args.slice(0, 2).join(" ")}`, cfg.token);
  const text = (result.stdout || "").trim();
  if (!text) return null;
  return JSON.parse(text);
}

function gitText(cfg, args) {
  return must(git(cfg, args), `git ${args[0]}`, cfg.token).stdout.trim();
}

function sleepSync(seconds) {
  if (seconds <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
  } catch {
    spawnSync("sleep", [String(seconds)]);
  }
}

function configureIdentity(cfg) {
  must(git(cfg, ["config", "user.name", BOT_NAME]), "git config user.name", cfg.token);
  must(git(cfg, ["config", "user.email", BOT_EMAIL]), "git config user.email", cfg.token);
}

function requireSingleParent(cfg, sha) {
  const line = gitText(cfg, ["rev-list", "--parents", "-n", "1", sha]);
  const count = parentCount(line);
  if (count !== 1) throw new Error(`refusing to revert a commit with ${count} parents`);
}

function requireHead(cfg, branch) {
  const head = gitText(cfg, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (head !== branch) throw new Error("HEAD is not the revert branch");
}

function requireAtSha(cfg) {
  const head = gitText(cfg, ["rev-parse", "HEAD"]);
  if (head !== cfg.sha) throw new Error("checkout is not the failing commit");
}

function loadGate(cfg) {
  const payload = ghJson(cfg, [
    "api",
    `repos/${cfg.repo}/actions/workflows/${CI_WORKFLOW}/runs?head_sha=${cfg.sha}&event=push&per_page=20`,
  ]);
  const run = latestPushRun(payload, cfg.sha);
  if (!run) return { state: "missing", runUrl: "" };
  const jobs = ghJson(cfg, ["api", `repos/${cfg.repo}/actions/runs/${run.id}/jobs?per_page=100`]);
  return interpretGate(run, jobs?.jobs ?? []);
}

function loadMessage(cfg) {
  const commit = ghJson(cfg, ["api", `repos/${cfg.repo}/commits/${cfg.sha}`]);
  return commit?.commit?.message ?? "";
}

function loadOpen(cfg, branch) {
  const prs = ghJson(cfg, [
    "pr", "list",
    "--repo", cfg.repo,
    "--state", "open",
    "--head", headFilter(cfg.repo, branch),
    "--json", "number,headRefName",
  ]);
  return hasOpenRevert(prs, branch);
}

function publish(cfg, branch, title, body) {
  requireHead(cfg, branch);
  must(gh(cfg, ["auth", "setup-git"]), "gh auth setup-git", cfg.token);
  must(git(cfg, ["push", "origin", pushRefspec(branch)]), "git push", cfg.token);
  const created = must(
    gh(cfg, ["pr", "create", "--repo", cfg.repo, "--base", "main", "--head", branch, "--title", title, "--body", body]),
    "gh pr create",
    cfg.token,
  ).stdout.trim();
  const number = pullNumberFromUrl(created, cfg.repo);
  const commands = ghCommandList({ repo: cfg.repo, branch, title, body, number });
  const merge = gh(cfg, commands.merge);
  if (merge.status === 0) console.log("opened " + created + " on " + branch + " and enabled auto-merge");
  else {
    const detail = redact((merge.stderr || merge.stdout || "").trim().slice(0, 300), cfg.token);
    console.log("opened " + created + " on " + branch + "; auto-merge not enabled: " + detail);
  }
  return { number, url: created.split("\n").pop() };
}

function commentOnOriginal(cfg, createdNumber, revertUrl, runUrl) {
  const pulls = ghJson(cfg, ["api", `repos/${cfg.repo}/commits/${cfg.sha}/pulls`]);
  const numbers = associatedPullNumbers(Array.isArray(pulls) ? pulls : []).filter((n) => n !== createdNumber);
  if (numbers.length === 0) {
    console.log("no linked pull request; the revert pull request asks for a fix pull request");
    return;
  }
  const body = fixForwardBody({ sha: cfg.sha, revertUrl, runUrl });
  for (const number of numbers) {
    must(
      gh(cfg, ["pr", "comment", String(number), "--repo", cfg.repo, "--body", body]),
      "gh pr comment",
      cfg.token,
    );
    console.log(`commented on #${number}`);
  }
}

const QUEUE_BASE = "main";
const QUEUE_REFS_QUERY =
  "query($owner:String!,$name:String!,$prefix:String!){repository(owner:$owner,name:$name){refs(refPrefix:$prefix,first:20){nodes{name target{oid}}}}}";

export function queueRefsArgs(repo, number, base = QUEUE_BASE) {
  if (!Number.isInteger(number) || number < 1) throw new Error("pull number must be positive");
  const [owner, name] = assertRepo(repo).split("/");
  const prefix = "refs/heads/gh-readonly-queue/" + base + "/pr-" + number + "-";
  return ["api", "graphql", "--raw-field", "query=" + QUEUE_REFS_QUERY, "--raw-field", "owner=" + owner, "--raw-field", "name=" + name, "--raw-field", "prefix=" + prefix];
}

/** The merge queue ref gh-readonly-queue/<base>/pr-<number>-<sha> of this pull request, or null. */
export function queueRefFor(payload, number, base = QUEUE_BASE) {
  const nodes = payload?.data?.repository?.refs?.nodes;
  if (!Array.isArray(nodes) || !Number.isInteger(number) || number < 1) return null;
  const pattern = new RegExp("^refs/heads/gh-readonly-queue/" + base + "/pr-" + number + "-[0-9a-f]{40}$");
  for (const node of nodes) {
    const name = String(node?.name ?? "");
    const sha = node?.target?.oid;
    if (pattern.test(name.startsWith("refs/heads/") ? name : "refs/heads/" + name) && SHA_RE.test(sha ?? "")) {
      return { ref: name.startsWith("refs/heads/") ? name.slice(11) : name, sha };
    }
  }
  return null;
}

/**
 * True when checks are running or done on the queue sha: any merge_group ci.yml
 * run, or a dispatched ci.yml run that is queued, in progress or completed with
 * success. A failed, cancelled, skipped or timed out dispatch does not count, so
 * it is retried.
 */
export function queueChecksStarted(payload, sha) {
  const rows = Array.isArray(payload) ? payload : payload?.workflow_runs;
  if (!Array.isArray(rows)) return false;
  return rows.some((run) => {
    if (run?.head_sha !== sha || String(run?.path ?? "").split("@")[0] !== ".github/workflows/ci.yml") return false;
    if (run.event === "merge_group") return true;
    if (run.event !== "workflow_dispatch") return false;
    return run.status !== "completed" || run.conclusion === "success";
  });
}

const MAX_QUEUE_DISPATCHES = 3;

export function dispatchQueueArgs(repo, ref, base = QUEUE_BASE) {
  if (!new RegExp("^refs/heads/gh-readonly-queue/" + base + "/pr-[1-9][0-9]*-[0-9a-f]{40}$").test("refs/heads/" + (ref ?? ""))) {
    throw new Error("refusing to dispatch outside a merge queue ref");
  }
  return ["workflow", "run", "ci.yml", "--repo", assertRepo(repo), "--ref", ref];
}

/**
 * A pull request opened with GITHUB_TOKEN gets its pull_request runs held as
 * action_required. Approve them, wait for the required checks, and if
 * auto-merge has not queued the pull request, call enqueuePullRequest.
 */
function settle(cfg, number) {
  let enqueues = 0;
  let last = "no poll";
  let queued = false;
  // Per queue sha: how many dispatches, and on which pass the last one went out.
  const kicked = new Map();
  const reported = new Set();
  let pass = 0;
  const kickQueueChecks = () => {
    pass += 1;
    let entry = null;
    try {
      entry = queueRefFor(ghJson(cfg, queueRefsArgs(cfg.repo, number)), number);
    } catch (error) {
      console.log("queue ref read failed: " + error.message);
    }
    if (!entry) return;
    let started = true;
    try {
      started = queueChecksStarted(ghJson(cfg, headRunsArgs(cfg.repo, entry.sha)), entry.sha);
    } catch (error) {
      console.log("queue run list failed: " + error.message);
      return;
    }
    if (started) {
      if (!reported.has(entry.sha)) console.log("queue checks running on " + entry.sha);
      reported.add(entry.sha);
      return;
    }
    // No counting run: none yet, or only failed or cancelled dispatches. Wait two
    // passes after a dispatch so the run list can catch up, then retry, at most
    // MAX_QUEUE_DISPATCHES times per queue sha.
    const seen = kicked.get(entry.sha) ?? { count: 0, pass: 0 };
    if (seen.count >= MAX_QUEUE_DISPATCHES || (seen.count > 0 && pass - seen.pass < 2)) return;
    kicked.set(entry.sha, { count: seen.count + 1, pass });
    const dispatched = gh(cfg, dispatchQueueArgs(cfg.repo, entry.ref));
    if (dispatched.status === 0) {
      console.log("dispatched ci.yml on " + entry.ref + " at " + entry.sha + " (attempt " + (seen.count + 1) + ")");
    } else {
      console.log("dispatch ci.yml on " + entry.ref + " failed: " + redact((dispatched.stderr || dispatched.stdout || "").trim().slice(0, 300), cfg.token));
    }
  };
  for (const delay of cfg.settleDelays) {
    if (delay > 0) sleepSync(delay);
    let pull = null;
    try {
      pull = ghJson(cfg, pullStateArgs(number, cfg.repo))?.data?.repository?.pullRequest ?? null;
    } catch (error) {
      console.log("pull request read failed: " + error.message);
    }
    const decision = settleDecision(pull);
    last = decision.reason;
    if (decision.action === "done" && decision.reason === "merged") {
      console.log("settled: pull " + number + " merged");
      return { ok: true, result: "merged", enqueues };
    }
    if (decision.action === "done") {
      // In the merge queue. A GITHUB_TOKEN enqueue does not start merge_group
      // runs, so dispatch ci.yml on the queue ref when no checks started there.
      queued = true;
      kickQueueChecks();
      last = "in-merge-queue";
      continue;
    }
    if (decision.action === "stop") {
      console.log("stopped: pull " + number + " " + decision.reason);
      return { ok: false, result: decision.reason, enqueues };
    }
    if (SHA_RE.test(pull?.headRefOid ?? "")) {
      let pending = [];
      try {
        pending = runsNeedingApproval(ghJson(cfg, headRunsArgs(cfg.repo, pull.headRefOid)), pull.headRefOid, cfg.repo);
      } catch (error) {
        console.log("run list failed: " + error.message);
      }
      for (const id of pending) {
        const approved = gh(cfg, approveRunArgs(cfg.repo, id));
        const detail = redact((approved.stderr || approved.stdout || "").trim().slice(0, 300), cfg.token);
        console.log(approved.status === 0 ? "approved run " + id : "approve run " + id + " failed: " + detail);
      }
    }
    if (decision.action === "enqueue" && enqueues < MAX_ENQUEUE_TRIES) {
      enqueues += 1;
      const queued = gh(cfg, enqueueArgs(pull.id));
      const text = redact((queued.status === 0 ? queued.stdout : queued.stderr || queued.stdout || "").trim().slice(0, 1000), cfg.token);
      console.log("enqueuePullRequest " + (queued.status === 0 ? "response: " : "failed: ") + text);
    }
  }
  if (queued) {
    console.log("settled: pull " + number + " in-merge-queue, queue watch ended");
    return { ok: true, result: "in-merge-queue", enqueues };
  }
  console.log("timeout: pull " + number + " not queued, last state " + last);
  return { ok: false, result: "timeout", enqueues };
}

function settleExit(cfg, number) {
  const settled = settle(cfg, number);
  if (settled.ok) return 0;
  console.error("::error::revert pull request " + number + " did not reach the merge queue: " + settled.result);
  return 1;
}

function performRevert(cfg, runUrl, leaked) {
  const branch = revertBranch(cfg.sha);
  const title = revertTitle(cfg.sha);
  const body = revertBody({ sha: cfg.sha, runUrl, secretScanFailed: leaked });
  requireAtSha(cfg);
  requireSingleParent(cfg, cfg.sha);
  configureIdentity(cfg);
  must(git(cfg, ["switch", "-c", branch]), "git switch", cfg.token);
  must(git(cfg, ["revert", "--no-edit", cfg.sha]), "git revert", cfg.token);
  must(git(cfg, ["commit", "--amend", "--no-edit", "--trailer", BOT_MARKER]), "git commit", cfg.token);
  const message = gitText(cfg, ["log", "-1", "--format=%B"]);
  if (!isBotRevertMessage(message)) throw new Error("revert commit is missing the bot marker");
  const published = publish(cfg, branch, title, body);
  commentOnOriginal(cfg, published.number, published.url, runUrl);
  return settleExit(cfg, published.number);
}

function performSelftest(cfg) {
  const branch = selftestBranch(cfg.runId);
  const title = SELFTEST_SUBJECT;
  const body = selftestBody({ runId: cfg.runId, runUrl: cfg.runUrl });
  configureIdentity(cfg);
  must(git(cfg, ["switch", "-c", branch]), "git switch", cfg.token);
  must(git(cfg, ["commit", "--allow-empty", "-m", SELFTEST_SUBJECT]), "git commit", cfg.token);
  const subject = gitText(cfg, ["log", "-1", "--format=%s"]);
  if (subject !== SELFTEST_SUBJECT) throw new Error("selftest subject drifted");
  const published = publish(cfg, branch, title, body);
  return settleExit(cfg, published.number);
}

function waitForFailure(cfg) {
  const branch = revertBranch(cfg.sha);
  let decision = { action: "wait", reason: "CI Gate has not finished" };
  let runUrl = "";
  let leaked = false;
  for (const delay of cfg.delays) {
    if (delay > 0) sleepSync(delay);
    const gate = loadGate(cfg);
    runUrl = gate.runUrl;
    leaked = gate.secretScanFailed === true;
    const message = gate.state === "failure" ? loadMessage(cfg) : "";
    const openPr = gate.state === "failure" ? loadOpen(cfg, branch) : false;
    decision = decide({ mode: "push", gate: gate.state, message, openPr });
    console.log(`CI Gate: ${gate.state}${decision.action === "wait" ? "" : ` (${decision.action})`}`);
    if (decision.action !== "wait") break;
  }
  return { decision, runUrl, secretScanFailed: leaked };
}

export function configFromEnv(env) {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN || "";
  if (!token) throw new Error("GH_TOKEN is required");
  const mode = env.MODE || "push";
  if (mode !== "push" && mode !== "selftest") throw new Error("MODE must be push or selftest");
  return {
    mode,
    token,
    repo: assertRepo(env.REPO || env.GITHUB_REPOSITORY || ""),
    sha: mode === "push" ? assertSha(env.SHA || env.GITHUB_SHA || "") : "",
    runId: mode === "selftest" ? String(env.RUN_ID || env.GITHUB_RUN_ID || "") : "",
    runUrl: env.RUN_URL || "",
    delays: parseDelays(env.AUTOREVERT_DELAYS || DEFAULT_DELAYS),
    settleDelays: parseDelays(env.AUTOREVERT_SETTLE_DELAYS || DEFAULT_SETTLE_DELAYS, 80),
    ghBin: env.GH_BIN || "gh",
    gitBin: env.GIT_BIN || "git",
    cwd: env.AUTOREVERT_CWD || process.cwd(),
    actions: env.GITHUB_ACTIONS === "true",
  };
}

export function main(argv, env = process.env) {
  if (argv[0] !== "run") {
    console.log("usage: node scripts/autorevert.mjs run");
    return argv.length === 0 ? 0 : 1;
  }
  const cfg = configFromEnv(env);
  if (!cfg.actions) throw new Error("autorevert runs inside GitHub Actions");
  if (cfg.mode === "selftest") return performSelftest(cfg);
  const waited = waitForFailure(cfg);
  if (waited.decision.action === "wait") {
    console.error("::error::CI Gate did not finish before the wait ended");
    return 1;
  }
  if (waited.decision.action === "skip") {
    console.log(waited.decision.reason);
    return 0;
  }
  if (waited.decision.action !== "revert") {
    console.error(`::error::${waited.decision.reason}`);
    return 1;
  }
  return performRevert(cfg, waited.runUrl, waited.secretScanFailed);
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    const secret = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
    const message = redact(error instanceof Error ? error.message : String(error), secret);
    console.error(`::error::${message}`);
    process.exit(1);
  }
}
