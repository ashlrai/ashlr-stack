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
// Culprit guard: only a commit whose first parent has a completed green push
// CI Gate run is reverted, and only one revert/ pull request is open at a time.
// A gap in the push runs flags the range in an issue instead of guessing.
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
//   AUTOREVERT_QUEUE_POLL   "fast slow watch passes": seconds between polls once queued
//                           (fast until checks run on the queue sha), watch seconds, max polls
//   GH_BIN GIT_BIN  executables (tests point these at stubs)
//   GITHUB_ACTIONS  must be "true" (tests set it; a laptop shell cannot push)

import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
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

export function decide({ mode, gate, message, openPr, guard }) {
  if (mode === "selftest") return { action: "selftest", reason: "" };
  if (mode !== "push") return { action: "refuse", reason: "unsupported mode" };
  if (gate === "pending" || gate === "missing") {
    return { action: "wait", reason: "CI Gate has not finished" };
  }
  if (gate !== "failure") return { action: "skip", reason: `CI Gate is ${gate}` };
  if (isBotRevertMessage(message)) return { action: "skip", reason: "failing commit is a bot revert" };
  if (openPr) return { action: "skip", reason: "open revert pull request exists" };
  // The guard result of decideRevertGuard. Without it the failing commit is not proven to be the culprit.
  if (!guard) return { action: "skip", reason: "revert guard could not be read" };
  if (guard.action !== "revert") return { action: "skip", reason: guard.reason, ...(guard.flag ? { flag: guard.flag } : {}) };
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
// Re-enqueues after a queue entry dropped out without merging (for example
// checks_timed_out). Before the first entry is seen, a few attempts cover a
// refused or lagging enqueue.
const MAX_ENQUEUE_TRIES = 2;
const MAX_INITIAL_ENQUEUE_TRIES = 3;
const MAX_REF_READ_FAILURES = 6;
// Seconds between polls once queued: fast until checks run on the queue sha, then
// slow. The queue watch ends after QUEUE_WATCH seconds or QUEUE_PASSES polls.
export const DEFAULT_QUEUE_POLL = "5 20 1500 400";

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

// ---- Revert guard -----------------------------------------------------------
// A revert is only safe when the failing commit itself turned main from green to
// red. That is proven from the first parent's own push run: its CI Gate job
// (workflow CI, event push, not the merge_group run that shares the sha) must be
// a completed success. Anything else, red, missing, cancelled or pending, skips.
// When a commit between the last green push run and the failing one has no
// completed push run, the culprit is unclear: skip and flag instead of guessing.

export const GATE_JOB = "CI Gate";
export const GATE_WORKFLOW = "CI";
export const GUARD_WINDOW = 25;
export const GATE_BATCH = 5;
export const FLAG_TITLE = "auto-revert: main red, culprit unclear";

const CHAIN_QUERY =
  "query($owner:String!,$name:String!,$sha:GitObjectID!,$n:Int!){repository(owner:$owner,name:$name){object(oid:$sha){... on Commit{history(first:$n){nodes{oid parents(first:2){nodes{oid}}}}}}}}";
const GATE_FIELDS = `oid checkSuites(first:50){nodes{workflowRun{event workflow{name resourcePath}} checkRuns(first:3,filterBy:{checkName:"${GATE_JOB}"}){nodes{name status conclusion}}}}`;
const REVERT_REFS_QUERY =
  'query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){refs(refPrefix:"refs/heads/revert/",first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{name associatedPullRequests(first:5,states:OPEN){nodes{number headRefName}}}}}}';
const OPEN_ISSUES_QUERY =
  "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){issues(states:OPEN,first:100,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number title}}}}";

export function gateChainArgs(repo, sha) {
  assertSha(sha);
  const [owner, name] = assertRepo(repo).split("/");
  return ["api", "graphql", "--raw-field", `query=${CHAIN_QUERY}`, "--raw-field", `owner=${owner}`, "--raw-field", `name=${name}`, "--raw-field", `sha=${sha}`, "--field", `n=${GUARD_WINDOW + 1}`];
}

export function gateStatesArgs(repo, shas) {
  const [owner, name] = assertRepo(repo).split("/");
  if (!Array.isArray(shas) || shas.length < 1 || shas.length > GATE_BATCH) {
    throw new Error(`gate state batch must hold 1 to ${GATE_BATCH} shas`);
  }
  const fields = shas.map((sha, i) => `c${i}:object(oid:"${assertSha(sha)}"){... on Commit{${GATE_FIELDS}}}`).join(" ");
  return [
    "api", "graphql", "--raw-field",
    `query=query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${fields}}}`,
    "--raw-field", `owner=${owner}`, "--raw-field", `name=${name}`,
  ];
}

export function openRevertRefsArgs(repo, after = null) {
  const [owner, name] = assertRepo(repo).split("/");
  const args = ["api", "graphql", "--raw-field", `query=${REVERT_REFS_QUERY}`, "--raw-field", `owner=${owner}`, "--raw-field", `name=${name}`];
  if (after) args.push("--raw-field", `after=${after}`);
  return args;
}

export function openIssuesArgs(repo) {
  const [owner, name] = assertRepo(repo).split("/");
  return ["api", "graphql", "--raw-field", `query=${OPEN_ISSUES_QUERY}`, "--raw-field", `owner=${owner}`, "--raw-field", `name=${name}`];
}

/**
 * State of one commit's own push run of the CI Gate job: success, failure,
 * pending, cancelled (skipped and neutral too) or missing (no push run at all).
 * checkSuites carry the event, so the merge_group and dispatch runs on the same
 * sha never count.
 */
export function pushGateState(commit) {
  const runs = [];
  for (const suite of commit?.checkSuites?.nodes ?? []) {
    const run = suite?.workflowRun;
    if (run?.event !== "push" || run?.workflow?.name !== GATE_WORKFLOW) continue;
    if (!String(run?.workflow?.resourcePath ?? "").endsWith(`/${CI_WORKFLOW}`)) continue;
    for (const check of suite?.checkRuns?.nodes ?? []) if (check?.name === GATE_JOB) runs.push(check);
  }
  if (runs.length === 0) return "missing";
  const done = runs.filter((check) => check.status === "COMPLETED");
  if (done.some((check) => check.conclusion === "SUCCESS")) return "success";
  if (done.length < runs.length) return "pending";
  if (done.some((check) => ["FAILURE", "TIMED_OUT", "STARTUP_FAILURE"].includes(check.conclusion))) return "failure";
  return "cancelled";
}

/** First-parent chain, newest first: [{ sha, parent }], or null when unreadable. */
export function parseGateChain(payload) {
  const nodes = payload?.data?.repository?.object?.history?.nodes;
  if (!Array.isArray(nodes)) return null;
  return nodes
    .filter((node) => SHA_RE.test(node?.oid ?? ""))
    .map((node) => ({ sha: node.oid, parent: node.parents?.nodes?.[0]?.oid ?? null }));
}

/** Map of sha to push gate state from a gateStatesArgs payload. */
export function parseGateStates(payload) {
  const repository = payload?.data?.repository;
  const states = new Map();
  for (const commit of repository && typeof repository === "object" ? Object.values(repository) : []) {
    if (SHA_RE.test(commit?.oid ?? "")) states.set(commit.oid, pushGateState(commit));
  }
  return states;
}

/**
 * Rows for assessParentGate, newest first: the failing commit, then its first
 * parents until the first green push gate or the end of the window. The failing
 * commit's own state is not read. Null when any read is unusable. read(args)
 * returns the gh stdout.
 */
export function collectGateHistory({ repo, failedSha, read }) {
  const chain = parseGateChain(JSON.parse(read(gateChainArgs(repo, failedSha))));
  const parentOf = new Map((chain ?? []).map((commit) => [commit.sha, commit.parent]));
  if (!parentOf.has(failedSha)) return null;
  const rows = [{ sha: failedSha, parent: parentOf.get(failedSha), state: "failure" }];
  let next = parentOf.get(failedSha);
  while (next && parentOf.has(next)) {
    const shas = [];
    for (let sha = next; sha && parentOf.has(sha) && shas.length < GATE_BATCH; sha = parentOf.get(sha)) shas.push(sha);
    const states = parseGateStates(JSON.parse(read(gateStatesArgs(repo, shas))));
    for (const sha of shas) {
      const state = states.get(sha);
      if (!state) return null;
      rows.push({ sha, parent: parentOf.get(sha), state });
      if (state === "success") return rows;
    }
    next = parentOf.get(shas.at(-1));
  }
  return rows;
}

/**
 * Walk the first-parent chain from the failing commit back to the last commit
 * whose push gate completed green. The failing commit may be reverted only when
 * that commit is its immediate parent. A missing or cancelled push run between
 * them makes the culprit unclear: skip with a flag.
 */
export function assessParentGate({ failedSha, history }) {
  assertSha(failedSha);
  if (!Array.isArray(history)) return { ok: false, reason: "gate-history-unreadable" };
  const bySha = new Map(history.map((commit) => [commit.sha, commit]));
  const failed = bySha.get(failedSha);
  if (!failed) return { ok: false, reason: "gate-history-unreadable" };
  if (!failed.parent) return { ok: false, reason: "no-parent-commit" };
  const chain = [];
  let lastGreen = null;
  for (let sha = failed.parent; sha; ) {
    const commit = bySha.get(sha);
    if (!commit) break;
    chain.push(commit);
    if (commit.state === "success") {
      lastGreen = commit.sha;
      break;
    }
    sha = commit.parent;
  }
  const parent = chain[0];
  if (!parent) return { ok: false, reason: "gate-history-unreadable" };
  if (parent.state === "success") return { ok: true, lastGreen: parent.sha };
  const suspects = (lastGreen ? chain.slice(0, -1) : chain).map(({ sha, state }) => ({ sha, state }));
  suspects.push({ sha: failedSha, state: "failed-here" });
  const unclear = suspects.some((commit) => commit.state === "missing" || commit.state === "cancelled");
  if (unclear && lastGreen) {
    return { ok: false, reason: "culprit-unclear", flag: { lastGreen, sha: failedSha, suspects } };
  }
  const label = { failure: "red", pending: "pending", missing: "missing", cancelled: "cancelled" }[parent.state] ?? parent.state;
  return { ok: false, reason: `parent-gate-${label}`, lastGreen };
}

/** Open revert/* pull requests from the revert refs pages: [{ number, headRefName }]. */
export function openRevertPulls(payloads) {
  const out = [];
  for (const payload of Array.isArray(payloads) ? payloads : [payloads]) {
    for (const ref of payload?.data?.repository?.refs?.nodes ?? []) {
      for (const pull of ref?.associatedPullRequests?.nodes ?? []) {
        if (Number.isInteger(pull?.number) && String(pull?.headRefName ?? "").startsWith("revert/")) {
          out.push({ number: pull.number, headRefName: pull.headRefName });
        }
      }
    }
  }
  return out;
}

/**
 * The whole guard as one pure decision: the parent gate first (it can flag),
 * then the cap of one open revert pull request per repo. An open pull request on
 * this commit's own revert branch is the reuse case and does not count.
 */
export function decideRevertGuard({ failedSha, history, openReverts }) {
  const gate = assessParentGate({ failedSha, history });
  if (!gate.ok) return { action: "skip", reason: gate.reason, ...(gate.flag ? { flag: gate.flag } : {}) };
  if (!Array.isArray(openReverts)) return { action: "skip", reason: "open-reverts-unreadable" };
  const others = openReverts.filter((pull) => pull.headRefName !== revertBranch(failedSha));
  if (others.length > 0) return { action: "skip", reason: "revert-pr-open", openNumbers: others.map((pull) => pull.number) };
  return { action: "revert", lastGreen: gate.lastGreen };
}

const short = (sha) => String(sha).slice(0, 12);

export function flagTitle({ lastGreen, sha }) {
  return `${FLAG_TITLE} (${short(lastGreen)}..${short(sha)})`;
}

/** An open issue for the same window: the last green sha pins the range, the tip moves. */
export function findFlagIssue(issues, { lastGreen }) {
  const prefix = `${FLAG_TITLE} (${short(lastGreen)}..`;
  const hit = (Array.isArray(issues) ? issues : []).filter((issue) => String(issue?.title ?? "").startsWith(prefix));
  return hit.length === 0 ? null : hit.reduce((a, b) => (b.number < a.number ? b : a));
}

export function flagAnnotation(flag) {
  return `::error::auto-revert skipped, culprit unclear: last green push CI Gate is ${flag.lastGreen}, suspect range ${short(flag.lastGreen)}..${short(flag.sha)} (${flag.suspects.length} commits)`;
}

function suspectLine(commit, withGate) {
  if (commit.state === "failed-here") return `- ${commit.sha} failed in this run`;
  return withGate ? `- ${commit.sha} push CI Gate: ${commit.state}` : `- ${commit.sha} ${commit.state}`;
}

export function flagBody(flag, runUrl) {
  return [
    "Main is red and auto-revert did not revert anything: a commit between the last green push run and the failing one has no completed push CI Gate run, so the culprit cannot be told from the history.",
    "",
    `Last green push CI Gate: ${flag.lastGreen}`,
    `Failing commit: ${flag.sha}`,
    `Suspect range: ${short(flag.lastGreen)}..${short(flag.sha)} (newest first)`,
    ...flag.suspects.map((commit) => suspectLine(commit, true)),
    "",
    `Failed run: ${runUrl || "unknown"}`,
    "",
    "Find the commit that broke main (start with the ones marked missing or cancelled), then fix forward or open one revert pull request by hand. Auto-revert will not open another while a revert/ pull request is open.",
  ].join("\n");
}

/** Pure: open the deduped issue, or point at the open one for this window. */
export function planFlag(flag, issues, runUrl) {
  const existing = findFlagIssue(issues, flag);
  if (existing) return { action: "exists", number: existing.number };
  const title = flagTitle(flag);
  return { action: "open", title, body: flagBody(flag, runUrl) };
}

export function flagSummary(flag, outcome) {
  const issue = outcome.action === "exists" ? `issue #${outcome.number} already open for this range` : "issue opened for this range";
  return [
    "### Auto-revert skipped: culprit unclear",
    "",
    `Last green push CI Gate: ${flag.lastGreen}`,
    `Suspect range: ${short(flag.lastGreen)}..${short(flag.sha)}`,
    ...flag.suspects.map((commit) => suspectLine(commit, false)),
    "",
    `No revert was opened. ${issue}.`,
  ].join("\n");
}

function spawn(bin, args, cwd, token) {
  const script = /\.[cm]?js$/.test(bin);
  const result = script
    ? spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", cwd })
    : spawnSync(bin, args, { encoding: "utf8", cwd });
  // Bun 1.2 also sets error when the child exits non-zero; only a failed spawn (no status) is fatal.
  if (result.error && result.status === null) throw new Error(redact(result.error.message, token));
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

function readText(cfg, args) {
  return must(gh(cfg, args), `gh ${args.slice(0, 2).join(" ")}`, cfg.token).stdout;
}

function loadOpenReverts(cfg) {
  const pages = [];
  let after = null;
  for (let page = 0; page < 5; page += 1) {
    const payload = JSON.parse(readText(cfg, openRevertRefsArgs(cfg.repo, after)));
    pages.push(payload);
    const info = payload?.data?.repository?.refs?.pageInfo;
    if (!info?.hasNextPage) return openRevertPulls(pages);
    after = info.endCursor;
  }
  return null;
}

// Reads fail closed: a null guard makes decide skip.
function loadGuard(cfg) {
  try {
    const history = collectGateHistory({ repo: cfg.repo, failedSha: cfg.sha, read: (args) => readText(cfg, args) });
    return decideRevertGuard({ failedSha: cfg.sha, history, openReverts: loadOpenReverts(cfg) });
  } catch (error) {
    console.log(`revert guard read failed: ${redact(error instanceof Error ? error.message : String(error), cfg.token)}`);
    return null;
  }
}

function appendSummary(cfg, text) {
  if (cfg.summary) appendFileSync(cfg.summary, `${text}\n`);
}

// Two jobs for one window can race past the listing: the higher number closes itself.
function closeDuplicateFlag(cfg, flag, ours) {
  if (!Number.isInteger(ours)) return;
  try {
    const issues = JSON.parse(readText(cfg, openIssuesArgs(cfg.repo))).data.repository.issues.nodes;
    const keep = findFlagIssue(issues, flag);
    if (keep && keep.number !== ours) {
      must(gh(cfg, ["issue", "close", String(ours), "--repo", cfg.repo, "--reason", "not planned", "--comment", `Duplicate of #${keep.number}: same last green sha.`]), "gh issue close", cfg.token);
      console.log(`closed duplicate issue #${ours} in favor of #${keep.number}`);
    }
  } catch (error) {
    console.log(`duplicate check failed: ${redact(error instanceof Error ? error.message : String(error), cfg.token)}`);
  }
}

// The ::error:: line, one deduped issue per window, and the step summary.
function reportFlag(cfg, flag) {
  console.log(flagAnnotation(flag));
  let outcome = { action: "open" };
  try {
    const issues = JSON.parse(readText(cfg, openIssuesArgs(cfg.repo))).data.repository.issues.nodes;
    outcome = planFlag(flag, issues, cfg.runUrl);
    if (outcome.action === "open") {
      const url = readText(cfg, ["issue", "create", "--repo", cfg.repo, "--title", outcome.title, "--body", outcome.body]).trim();
      console.log(`opened ${url}`);
      outcome = { ...outcome, number: Number(url.match(/\/issues\/(\d+)/)?.[1]) };
      closeDuplicateFlag(cfg, flag, outcome.number);
    } else {
      console.log(`issue #${outcome.number} is already open for this range`);
    }
  } catch (error) {
    console.log(`::error::could not open the flag issue: ${redact(error instanceof Error ? error.message : String(error), cfg.token)}`);
  }
  appendSummary(cfg, flagSummary(flag, outcome));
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
  "query($owner:String!,$name:String!,$prefix:String!){repository(owner:$owner,name:$name){refs(refPrefix:$prefix,first:100){nodes{name target{oid}}}}}";

export function queueRefsArgs(repo, number, base = QUEUE_BASE) {
  if (!Number.isInteger(number) || number < 1) throw new Error("pull number must be positive");
  const [owner, name] = assertRepo(repo).split("/");
  // GraphQL requires refPrefix to end with "/"; names come back with it stripped.
  const prefix = "refs/heads/gh-readonly-queue/" + base + "/";
  return ["api", "graphql", "--raw-field", "query=" + QUEUE_REFS_QUERY, "--raw-field", "owner=" + owner, "--raw-field", "name=" + name, "--raw-field", "prefix=" + prefix];
}

/**
 * The full ref of a refs() node. GraphQL strips the refPrefix from name, so with
 * the query prefix refs/heads/gh-readonly-queue/<base>/ a name is pr-<n>-<sha>.
 * Wider prefixes give <base>/pr-<n>-<sha> or gh-readonly-queue/..., and REST gives
 * a full refs/heads/ name. All are normalized, then matched strictly.
 */
function fullQueueRef(name, base) {
  if (name.startsWith("refs/heads/")) return name;
  if (name.startsWith("gh-readonly-queue/")) return "refs/heads/" + name;
  if (name.startsWith(base + "/")) return "refs/heads/gh-readonly-queue/" + name;
  if (name.startsWith("pr-")) return "refs/heads/gh-readonly-queue/" + base + "/" + name;
  return "refs/heads/" + name;
}

/** The merge queue ref gh-readonly-queue/<base>/pr-<number>-<sha> of this pull request, or null. */
export function queueRefFor(payload, number, base = QUEUE_BASE) {
  const nodes = payload?.data?.repository?.refs?.nodes;
  if (!Array.isArray(nodes) || !Number.isInteger(number) || number < 1) return null;
  const pattern = new RegExp("^refs/heads/gh-readonly-queue/" + base + "/pr-" + number + "-[0-9a-f]{40}$");
  for (const node of nodes) {
    const full = fullQueueRef(String(node?.name ?? ""), base);
    const sha = node?.target?.oid;
    if (pattern.test(full) && SHA_RE.test(sha ?? "")) return { ref: full.slice(11), sha };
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

export function parseQueuePoll(value) {
  const parts = String(value ?? "").trim().split(/[\s,]+/).filter(Boolean);
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) {
    throw new Error("queue poll must be four whole numbers: fast slow watch passes");
  }
  const [fast, slow, watch, passes] = parts.map(Number);
  if (fast > 60 || slow > 120 || watch > 3000 || passes < 1 || passes > 2000) throw new Error("queue poll out of range");
  return { fast, slow, watch, passes };
}

const GIVE_UP_TEXT = {
  "timeout": "the pull request never reached the merge queue",
  "enqueue-cap": "it dropped out of the merge queue and was re-enqueued the maximum number of times (" + MAX_ENQUEUE_TRIES + ") without merging",
  "queue-checks-not-started": "no ci.yml run started on its merge queue commit, even after dispatching it " + MAX_QUEUE_DISPATCHES + " times or failing to read the queue ref",
  "queue-watch-timeout": "it stayed in the merge queue past the watch limit without merging",
};

/** Close the bot's own revert pull request with the reason, so it never sits in or loops through the queue. */
function closeOwnPull(cfg, number, pull, reason) {
  if (!pull) {
    console.log("not closing pull " + number + ": it was never readable");
    return false;
  }
  const mismatch = revertPullMismatch(pull);
  if (mismatch) {
    console.log("not closing pull " + number + ": " + mismatch);
    return false;
  }
  if (pull.state === "CLOSED" || pull.state === "MERGED") return false;
  const why = GIVE_UP_TEXT[reason] ?? reason;
  const comment =
    "Auto-revert gave up and is closing this pull request: " + why + ". " +
    "It stops here instead of looping. The failing commit on main still needs a fix-forward or a manual revert.";
  const closed = gh(cfg, ["pr", "close", String(number), "--repo", cfg.repo, "--comment", comment]);
  console.log(
    closed.status === 0
      ? "closed pull " + number + ": " + why
      : "close pull " + number + " failed: " + redact((closed.stderr || closed.stdout || "").trim().slice(0, 300), cfg.token),
  );
  return closed.status === 0;
}

/**
 * A pull request opened with GITHUB_TOKEN gets its pull_request runs held as
 * action_required. Approve them, wait for the required checks, and if
 * auto-merge has not queued the pull request, call enqueuePullRequest. Once it is
 * queued, poll fast, dispatch ci.yml on the queue ref when no checks started
 * (GITHUB_TOKEN enqueues start no merge_group run), and give up, closing the
 * pull request, on a timeout, the re-enqueue cap or exhausted dispatches.
 */
function settle(cfg, number) {
  let enqueues = 0;
  let initialEnqueues = 0;
  let everQueued = false;
  let last = "no poll";
  let queued = false;
  let checksRunning = false;
  let lastPull = null;
  let refFailures = 0;
  // Per queue sha: how many dispatches, and on which pass the last one went out.
  const kicked = new Map();
  const reported = new Set();
  let pass = 0;
  // "started", "wait" or "exhausted"
  const kickQueueChecks = () => {
    pass += 1;
    let entry = null;
    try {
      entry = queueRefFor(ghJson(cfg, queueRefsArgs(cfg.repo, number)), number);
      refFailures = 0;
    } catch (error) {
      refFailures += 1;
      console.log("queue ref read failed (" + refFailures + " in a row): " + error.message);
      if (refFailures >= MAX_REF_READ_FAILURES) {
        console.log("queue ref read failed " + refFailures + " times in a row, giving up");
        return "exhausted";
      }
      return "wait";
    }
    if (!entry) return "wait";
    try {
      if (queueChecksStarted(ghJson(cfg, headRunsArgs(cfg.repo, entry.sha)), entry.sha)) {
        if (!reported.has(entry.sha)) console.log("queue checks running on " + entry.sha);
        reported.add(entry.sha);
        return "started";
      }
    } catch (error) {
      console.log("queue run list failed: " + error.message);
      return "wait";
    }
    // No counting run: none yet, or only failed or cancelled dispatches. Wait
    // three passes after a dispatch so the run list can catch up, then retry, at
    // most MAX_QUEUE_DISPATCHES times per queue sha, then give up.
    const seen = kicked.get(entry.sha) ?? { count: 0, pass: 0 };
    if (seen.count > 0 && pass - seen.pass < 3) return "wait";
    if (seen.count >= MAX_QUEUE_DISPATCHES) {
      console.log("ci.yml dispatch on " + entry.ref + " did not start checks after " + seen.count + " attempts");
      return "exhausted";
    }
    kicked.set(entry.sha, { count: seen.count + 1, pass });
    const dispatched = gh(cfg, dispatchQueueArgs(cfg.repo, entry.ref));
    if (dispatched.status === 0) {
      console.log("dispatched ci.yml on " + entry.ref + " at " + entry.sha + " (attempt " + (seen.count + 1) + ")");
    } else {
      console.log("dispatch ci.yml on " + entry.ref + " failed: " + redact((dispatched.stderr || dispatched.stdout || "").trim().slice(0, 300), cfg.token));
    }
    return "wait";
  };
  const giveUp = (reason) => {
    console.log("giving up on pull " + number + ": " + reason);
    closeOwnPull(cfg, number, lastPull, reason);
    return { ok: false, result: reason, enqueues };
  };
  const poll = cfg.queuePoll;
  let index = 0;
  let queuePasses = 0;
  let queuedSeconds = 0;
  for (;;) {
    let delay;
    if (queued) {
      if (queuePasses >= poll.passes || (poll.watch > 0 && queuedSeconds >= poll.watch)) return giveUp("queue-watch-timeout");
      delay = checksRunning ? poll.slow : poll.fast;
      queuePasses += 1;
      queuedSeconds += delay;
    } else {
      if (index >= cfg.settleDelays.length) break;
      delay = cfg.settleDelays[index];
      index += 1;
    }
    if (delay > 0) sleepSync(delay);
    let pull = null;
    try {
      pull = ghJson(cfg, pullStateArgs(number, cfg.repo))?.data?.repository?.pullRequest ?? null;
    } catch (error) {
      console.log("pull request read failed: " + error.message);
    }
    if (pull) lastPull = pull;
    if (queued && !pull) continue;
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
      everQueued = true;
      last = "in-merge-queue";
      const outcome = kickQueueChecks();
      checksRunning = outcome === "started";
      if (outcome === "exhausted") return giveUp("queue-checks-not-started");
      continue;
    }
    if (queued) {
      console.log("pull " + number + " left the merge queue without merging");
      queued = false;
      checksRunning = false;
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
    if (decision.action === "enqueue") {
      if (everQueued ? enqueues >= MAX_ENQUEUE_TRIES : initialEnqueues >= MAX_INITIAL_ENQUEUE_TRIES) {
        console.log("enqueue cap reached: " + enqueues + " re-enqueues after the queue entry dropped");
        return giveUp(everQueued ? "enqueue-cap" : "timeout");
      }
      if (everQueued) enqueues += 1;
      else initialEnqueues += 1;
      const result = gh(cfg, enqueueArgs(pull.id));
      const text = redact((result.status === 0 ? result.stdout : result.stderr || result.stdout || "").trim().slice(0, 1000), cfg.token);
      console.log("enqueuePullRequest " + (result.status === 0 ? "response: " : "failed: ") + text + (everQueued ? " (re-enqueue " + enqueues + " of " + MAX_ENQUEUE_TRIES + ")" : ""));
    }
  }
  console.log("timeout: pull " + number + " not queued, last state " + last);
  return giveUp("timeout");
}

function settleExit(cfg, number) {
  const settled = settle(cfg, number);
  if (settled.ok) return 0;
  console.error("::error::revert pull request " + number + " did not merge through the queue (" + settled.result + ")");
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
    const guard = gate.state === "failure" && !openPr && !isBotRevertMessage(message) ? loadGuard(cfg) : null;
    decision = decide({ mode: "push", gate: gate.state, message, openPr, guard });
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
    summary: env.GITHUB_STEP_SUMMARY || "",
    delays: parseDelays(env.AUTOREVERT_DELAYS || DEFAULT_DELAYS),
    settleDelays: parseDelays(env.AUTOREVERT_SETTLE_DELAYS || DEFAULT_SETTLE_DELAYS, 80),
    queuePoll: parseQueuePoll(env.AUTOREVERT_QUEUE_POLL || DEFAULT_QUEUE_POLL),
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
    if (waited.decision.flag) reportFlag(cfg, waited.decision.flag);
    else appendSummary(cfg, `### Auto-revert skipped\n\nReason: ${waited.decision.reason}`);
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
