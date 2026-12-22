import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BOT_MARKER,
  DEFAULT_SETTLE_DELAYS,
  SELFTEST_SUBJECT,
  approveRunArgs,
  assertRevertRef,
  associatedPullNumbers,
  assessParentGate,
  collectGateHistory,
  decide,
  decideRevertGuard,
  findFlagIssue,
  flagAnnotation,
  flagBody,
  flagSummary,
  flagTitle,
  gateChainArgs,
  gateStatesArgs,
  openIssuesArgs,
  openRevertPulls,
  openRevertRefsArgs,
  planFlag,
  pushGateState,
  dispatchQueueArgs,
  enqueueArgs,
  fixForwardBody,
  ghCommandList,
  hasOpenRevert,
  headRunsArgs,
  interpretGate,
  isBotRevertMessage,
  latestPushRun,
  parentCount,
  parseDelays,
  pullNumberFromUrl,
  pullStateArgs,
  queueChecksStarted,
  queueRefFor,
  queueRefsArgs,
  pushRefspec,
  redact,
  redactError,
  ROTATION_NOTICE,
  revertBody,
  revertBranch,
  revertTitle,
  runsNeedingApproval,
  safeGitHubUrl,
  selftestBody,
  selftestBranch,
  settleDecision,
  parseQueuePoll,
} from "./autorevert.mjs";

const SCRIPT = fileURLToPath(new URL("./autorevert.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHA = "a".repeat(40);
const T = 30000;

const GH_STUB = `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2).join(" ");
const routesFile = process.env.GH_STUB_ROUTES;
const log = process.env.GH_STUB_LOG;
if (log) appendFileSync(log, args + "\\n");
const routes = JSON.parse(readFileSync(routesFile, "utf8"));
for (const route of routes) {
  if (!args.includes(route.match)) continue;
  let response = route.responses[0];
  if (route.responses.length > 1) {
    response = route.responses.shift();
    writeFileSync(routesFile, JSON.stringify(routes));
  }
  if (response.stdout) process.stdout.write(response.stdout);
  if (response.stderr) process.stderr.write(response.stderr);
  process.exit(response.status ?? 0);
}
process.stderr.write("no route for: " + args + "\\n");
process.exit(2);
`;

const GIT_STUB = `import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
if (process.env.GIT_STUB_LOG) appendFileSync(process.env.GIT_STUB_LOG, args.join(" ") + "\\n");
if (args.includes("push")) process.exit(0);
const result = spawnSync("git", args, { encoding: "utf8" });
process.stdout.write(result.stdout ?? "");
process.stderr.write(result.stderr ?? "");
process.exit(result.status ?? 1);
`;

function json(body: unknown) {
  return { status: 0, stdout: JSON.stringify(body) };
}

function gitRepo() {
  const dir = mkdtempSync(join(tmpdir(), "autorevert-"));
  const git = (args: string[]) => {
    const result = spawnSync("git", ["-C", dir, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  git(["init", "-b", "main"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.com"]);
  writeFileSync(join(dir, "file.txt"), "one\n");
  git(["add", "file.txt"]);
  git(["commit", "-m", "first"]);
  writeFileSync(join(dir, "file.txt"), "two\n");
  git(["add", "file.txt"]);
  git(["commit", "-m", "second"]);
  return { dir, sha: git(["rev-parse", "HEAD"]) };
}

function fixture(routes: { match: string; responses: { status?: number; stdout?: string; stderr?: string }[] }[]) {
  const dir = mkdtempSync(join(tmpdir(), "autorevert-stub-"));
  const ghBin = join(dir, "gh-stub.mjs");
  const gitBin = join(dir, "git-stub.mjs");
  const routesFile = join(dir, "routes.json");
  const ghLog = join(dir, "gh.log");
  const gitLog = join(dir, "git.log");
  writeFileSync(ghBin, GH_STUB);
  writeFileSync(gitBin, GIT_STUB);
  writeFileSync(routesFile, JSON.stringify(routes));
  writeFileSync(ghLog, "");
  writeFileSync(gitLog, "");
  return { ghBin, gitBin, routesFile, ghLog, gitLog };
}

function runCli(
  fx: ReturnType<typeof fixture>,
  repo: { dir: string; sha: string },
  env: Record<string, string>,
) {
  return spawnSync(process.execPath, [SCRIPT, "run"], {
    encoding: "utf8",
    cwd: repo.dir,
    env: {
      ...baseEnv(),
      GITHUB_ACTIONS: "true",
      GH_TOKEN: "test-token",
      GH_BIN: fx.ghBin,
      GIT_BIN: fx.gitBin,
      GH_STUB_ROUTES: fx.routesFile,
      GH_STUB_LOG: fx.ghLog,
      GIT_STUB_LOG: fx.gitLog,
      REPO: "o/r",
      SHA: repo.sha,
      AUTOREVERT_DELAYS: "0",
      AUTOREVERT_SETTLE_DELAYS: "0",
      AUTOREVERT_QUEUE_POLL: "0 0 0 12",
      AUTOREVERT_CWD: repo.dir,
      ...env,
    },
  });
}

// Windows needs its system variables (SystemRoot, TEMP, ComSpec) or node and git
// fail to start; a PATH-only env is enough on POSIX but not there.
const SYSTEM_ENV = ["PATH", "SystemRoot", "SYSTEMROOT", "windir", "TEMP", "TMP", "ComSpec", "PATHEXT", "HOME", "USERPROFILE"];
const baseEnv = () =>
  Object.fromEntries(SYSTEM_ENV.flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key] as string]])));

const lines = (path: string) => readFileSync(path, "utf8").trim().split("\n").filter(Boolean);

const runPayload = (sha: string, patch: Record<string, unknown> = {}) =>
  json({
    workflow_runs: [
      {
        id: 10,
        head_sha: sha,
        event: "push",
        status: "completed",
        conclusion: "failure",
        html_url: "https://github.com/o/r/actions/runs/10",
        ...patch,
      },
    ],
  });

const HEAD = "c".repeat(40);
const OWN_RUN = {
  event: "pull_request",
  head_branch: "revert/selftest-44",
  head_repository: { full_name: "o/r" },
  repository: { full_name: "o/r" },
  actor: { login: "github-actions[bot]" },
};
const OWN_PULL = { isCrossRepository: false, headRefName: "revert/selftest-44", author: { login: "github-actions" } };
const pullView = (patch: Record<string, unknown> = {}) =>
  json({
    data: {
      repository: {
        pullRequest: {
          id: "PR_kwDOtest",
          state: "OPEN",
          merged: false,
          headRefOid: HEAD,
          ...OWN_PULL,
          mergeStateStatus: "BLOCKED",
          isInMergeQueue: false,
          ...patch,
        },
      },
    },
  });
const queuedView = () => pullView({ mergeStateStatus: "CLEAN", isInMergeQueue: true });
const mergedView = () => pullView({ state: "MERGED", merged: true });
// GraphQL refs() strips the refPrefix, so with refs/heads/gh-readonly-queue/main/ a node name is pr-<n>-<sha>.
const emptyRefs = json({ data: { repository: { refs: { nodes: [] } } } });
const pendingRuns = (...ids: number[]) =>
  json({ workflow_runs: ids.map((id) => ({ ...OWN_RUN, id, head_sha: HEAD, status: "completed", conclusion: "action_required" })) });

const jobs = (conclusion: string, status = "completed") =>
  json({ jobs: [{ name: "CI Gate", status, conclusion }] });

describe("branch names and the loop guard", () => {
  test("revert and selftest branches are distinct and reject bad ids", () => {
    expect(revertBranch(SHA)).toBe(`revert/${SHA}`);
    expect(selftestBranch("12345")).toBe("revert/selftest-12345");
    expect(() => revertBranch("abc")).toThrow();
    expect(() => revertBranch(SHA.toUpperCase())).toThrow();
    expect(() => selftestBranch("12abc")).toThrow();
    expect(() => selftestBranch("")).toThrow();
  });

  test("push refspecs stay on a revert branch", () => {
    expect(pushRefspec(`revert/${SHA}`)).toBe(`HEAD:refs/heads/revert/${SHA}`);
    expect(pushRefspec("revert/selftest-9")).toBe("HEAD:refs/heads/revert/selftest-9");
    for (const ref of ["main", "refs/heads/main", "revert/../main", "revert/selftest-", "-revert/x"]) {
      expect(() => assertRevertRef(ref)).toThrow();
      expect(() => pushRefspec(ref)).toThrow();
    }
  });

  test("only a Revert subject plus the bot marker is this bot's revert", () => {
    const marked = `Revert ${SHA}\n\n${BOT_MARKER}\n`;
    expect(isBotRevertMessage(marked)).toBe(true);
    expect(isBotRevertMessage(marked.replace(/\n/g, "\r\n"))).toBe(true);
    expect(isBotRevertMessage(`Revert "feature"\n\nThis reverts commit ${SHA}.\n`)).toBe(false);
    expect(isBotRevertMessage(`chore: autorevert selftest\n\n${BOT_MARKER}\n`)).toBe(false);
    expect(isBotRevertMessage("")).toBe(false);
  });

  test("decide skips a bot revert and an open revert pull request", () => {
    const marked = `Revert ${SHA}\n\n${BOT_MARKER}\n`;
    expect(decide({ mode: "push", gate: "failure", message: marked, openPr: false }).action).toBe("skip");
    expect(decide({ mode: "push", gate: "failure", message: "feat: break", openPr: true })).toMatchObject({
      action: "skip",
      reason: "open revert pull request exists",
    });
    const green = { action: "revert" };
    expect(decide({ mode: "push", gate: "failure", message: "feat: break", openPr: false, guard: green }).action).toBe("revert");
    expect(decide({ mode: "push", gate: "failure", message: "feat: break", openPr: false })).toMatchObject({
      action: "skip",
      reason: "revert guard could not be read",
    });
    expect(
      decide({ mode: "push", gate: "failure", message: "feat: break", openPr: false, guard: { action: "skip", reason: "parent-gate-red" } }),
    ).toEqual({ action: "skip", reason: "parent-gate-red" });
    expect(decide({ mode: "push", gate: "success", message: "feat: break", openPr: false }).action).toBe("skip");
    expect(decide({ mode: "push", gate: "cancelled", message: "feat: break", openPr: false }).action).toBe("skip");
    expect(decide({ mode: "push", gate: "pending", message: "", openPr: false }).action).toBe("wait");
    expect(decide({ mode: "selftest", gate: "success", message: "", openPr: false }).action).toBe("selftest");
    expect(decide({ mode: "other", gate: "failure", message: "", openPr: false }).action).toBe("refuse");
  });

  test("gate state follows the latest push run's CI Gate job", () => {
    const run = {
      id: 2,
      head_sha: SHA,
      event: "push",
      status: "in_progress",
      html_url: "https://github.com/o/r/actions/runs/2",
    };
    expect(latestPushRun({ workflow_runs: [{ ...run, id: 1 }, { ...run, id: 2, event: "schedule" }, run] }, SHA)?.id).toBe(2);
    expect(latestPushRun({ workflow_runs: [{ ...run, head_sha: "b".repeat(40) }] }, SHA)).toBeNull();
    expect(interpretGate(null, [])).toEqual({ state: "missing", runUrl: "", secretScanFailed: false });
    expect(interpretGate(run, []).state).toBe("pending");
    expect(interpretGate({ ...run, status: "completed" }, []).state).toBe("absent");
    expect(interpretGate(run, [{ name: "CI Gate", status: "completed", conclusion: "failure" }])).toMatchObject({
      state: "failure",
      secretScanFailed: false,
    });
    expect(
      interpretGate(run, [
        { name: "CI Gate", status: "completed", conclusion: "failure" },
        { name: "Secret scan (diff)", status: "completed", conclusion: "failure" },
      ]).secretScanFailed,
    ).toBe(true);
    expect(
      interpretGate(run, [
        { name: "CI Gate", status: "completed", conclusion: "failure" },
        { name: "secret-scan", status: "completed", conclusion: "failure" },
      ]).secretScanFailed,
    ).toBe(true);
    expect(
      interpretGate(run, [
        { name: "CI Gate", status: "completed", conclusion: "failure" },
        { name: "Secret scan (diff)", status: "completed", conclusion: "success" },
      ]).secretScanFailed,
    ).toBe(false);
    expect(interpretGate(run, [{ name: "CI Gate", status: "completed", conclusion: "success" }]).state).toBe("success");
    expect(interpretGate(run, [{ name: "OS", status: "completed", conclusion: "failure" }]).state).toBe("pending");
    expect(safeGitHubUrl("https://github.com/o/r/actions/runs/2")).toContain("/actions/runs/2");
    expect(safeGitHubUrl("http://github.com/o/r")).toBe("");
  });

  test("pull request commands cannot target main or carry a bypass flag", () => {
    const body = revertBody({ sha: SHA, runUrl: "https://github.com/o/r/actions/runs/10" });
    expect(body).toContain(BOT_MARKER);
    expect(body).toContain("https://github.com/o/r/actions/runs/10");
    expect(body).not.toContain(ROTATION_NOTICE);
    const leaked = revertBody({
      sha: SHA,
      runUrl: "https://github.com/o/r/actions/runs/10",
      secretScanFailed: true,
    });
    expect(leaked).toContain(ROTATION_NOTICE);
    expect(revertTitle(SHA)).toBe(`Revert ${SHA}`);
    const commands = ghCommandList({
      repo: "o/r",
      branch: `revert/${SHA}`,
      title: revertTitle(SHA),
      body,
      number: 9,
    });
    const flat = [...commands.create, ...commands.merge];
    expect(commands).not.toHaveProperty("dispatch");
    expect(commands.merge).toContain("--auto");
    expect(commands.merge).toContain("--squash");
    expect(commands.create).toContain("main");
    expect(flat.join(" ")).not.toContain("--admin");
    expect(flat.join(" ")).not.toContain("--force");
    expect(() => ghCommandList({ repo: "o/r", branch: "main", title: "t", body: "b", number: 1 })).toThrow();
    expect(() => ghCommandList({ repo: "o/r", branch: `revert/${SHA}`, title: "t", body: "b", number: 0 })).toThrow();
    expect(pullNumberFromUrl("https://github.com/o/r/pull/9", "o/r")).toBe(9);
    expect(() => pullNumberFromUrl("https://github.com/other/r/pull/9", "o/r")).toThrow();
    expect(hasOpenRevert([{ headRefName: `revert/${SHA}` }], `revert/${SHA}`)).toBe(true);
    expect(hasOpenRevert([{ headRefName: "revert/selftest-1" }], `revert/${SHA}`)).toBe(false);
    expect(associatedPullNumbers([{ number: 4 }, { number: 4 }, { number: 0 }, null])).toEqual([4]);
    expect(parentCount(`${SHA} ${"b".repeat(40)}`)).toBe(1);
    expect(parentCount(`${SHA} ${"b".repeat(40)} ${"c".repeat(40)}`)).toBe(2);
    expect(fixForwardBody({ sha: SHA, revertUrl: "https://github.com/o/r/pull/9", runUrl: "https://github.com/o/r/actions/runs/10" })).toContain(
      "fix pull request",
    );
    expect(selftestBody({ runId: "15", runUrl: "https://github.com/o/r/actions/runs/15" })).toContain("revert/selftest-15");
    expect(selftestBody({ runId: "15", runUrl: "https://github.com/o/r/actions/runs/15" })).not.toContain(BOT_MARKER);
    expect(redact("bearer TESTSECRET x-access-token:TEST@", "test-token")).not.toContain("TESTSECRET");
    expect(redactError(new Error("failed with test-token"), "test-token")).toBe("failed with ***");
    expect(redactError("plain test-token", "test-token")).toBe("plain ***");
  });
});

const PARENT = "d".repeat(40);
const gsuite = (
  event: string,
  conclusion: string | null,
  status = "COMPLETED",
  name = "CI Gate",
  workflow = "CI",
  resourcePath = "/o/r/actions/workflows/ci.yml",
) => ({
  workflowRun: { event, workflow: { name: workflow, resourcePath } },
  checkRuns: { nodes: [{ name, status, conclusion }] },
});
const gnode = (oid: string, parent: string | null, suites: unknown[]) => ({
  oid,
  parents: { nodes: parent ? [{ oid: parent }] : [] },
  checkSuites: { nodes: suites },
});
const chainPayload = (nodes: ReturnType<typeof gnode>[]) => ({
  data: { repository: { object: { history: { nodes: nodes.map((n) => ({ oid: n.oid, parents: n.parents })) } } } },
});
const statesPayload = (nodes: ReturnType<typeof gnode>[]) => ({
  data: { repository: Object.fromEntries(nodes.map((n, i) => [`c${i}`, { oid: n.oid, checkSuites: n.checkSuites }])) },
});
// A fake gh read over a commit list, serving the chain query and the batched state query.
function fakeRead(nodes: ReturnType<typeof gnode>[], calls: string[] = []) {
  return (args: string[]) => {
    const query = args.find((arg) => arg.startsWith("query=")) ?? "";
    calls.push(query);
    if (query.includes("history(first:")) return JSON.stringify(chainPayload(nodes));
    const repository: Record<string, unknown> = {};
    for (const match of query.matchAll(/(c\d+):object\(oid:"([0-9a-f]{40})"\)/g)) {
      const found = nodes.find((n) => n.oid === match[2]);
      repository[match[1] ?? ""] = found ? { oid: found.oid, checkSuites: found.checkSuites } : null;
    }
    return JSON.stringify({ data: { repository } });
  };
}
const hist = (...rows: [string, string | null, string][]) => rows.map(([sha, parent, state]) => ({ sha, parent, state }));
const guardRoutes = (nodes: ReturnType<typeof gnode>[], reverts: unknown[] = []) => [
  { match: "history(first:", responses: [json(chainPayload(nodes))] },
  { match: "checkSuites(first:50)", responses: [json(statesPayload(nodes.slice(1)))] },
  { match: "refs/heads/revert/", responses: [json({ data: { repository: { refs: { nodes: reverts } } } })] },
];

describe("revert guard", () => {
  test("push gate state reads only the push run of the CI workflow's CI Gate job", () => {
    const n = (suites: unknown[]) => gnode(SHA, null, suites);
    expect(pushGateState(n([gsuite("push", "SUCCESS")]))).toBe("success");
    expect(pushGateState(n([gsuite("merge_group", "SUCCESS")]))).toBe("missing");
    expect(pushGateState(n([gsuite("workflow_dispatch", "SUCCESS")]))).toBe("missing");
    expect(pushGateState(n([gsuite("push", "SUCCESS", "COMPLETED", "Other job")]))).toBe("missing");
    expect(pushGateState(n([gsuite("push", "SUCCESS", "COMPLETED", "CI Gate", "Release")]))).toBe("missing");
    expect(pushGateState(n([gsuite("push", "SUCCESS", "COMPLETED", "CI Gate", "CI", "/o/r/actions/workflows/other.yml")]))).toBe("missing");
    expect(pushGateState(n([gsuite("push", "FAILURE")]))).toBe("failure");
    expect(pushGateState(n([gsuite("push", "TIMED_OUT")]))).toBe("failure");
    expect(pushGateState(n([gsuite("push", "CANCELLED")]))).toBe("cancelled");
    expect(pushGateState(n([gsuite("push", "SKIPPED")]))).toBe("cancelled");
    expect(pushGateState(n([gsuite("push", null, "IN_PROGRESS")]))).toBe("pending");
    expect(pushGateState(n([gsuite("push", "FAILURE"), gsuite("push", "SUCCESS")]))).toBe("success");
    expect(pushGateState({})).toBe("missing");
  });

  test("the parent gate must be a completed push success, each other state skips with its own reason", () => {
    expect(assessParentGate({ failedSha: SHA, history: hist([SHA, PARENT, "failure"], [PARENT, null, "success"]) })).toEqual({
      ok: true,
      lastGreen: PARENT,
    });
    for (const [state, reason] of [
      ["failure", "parent-gate-red"],
      ["missing", "parent-gate-missing"],
      ["cancelled", "parent-gate-cancelled"],
      ["pending", "parent-gate-pending"],
    ] as const) {
      const got = assessParentGate({ failedSha: SHA, history: hist([SHA, PARENT, "failure"], [PARENT, "e".repeat(40), state]) });
      expect([got.ok, got.reason, got.flag]).toEqual([false, reason, undefined]);
    }
    expect(assessParentGate({ failedSha: SHA, history: null }).reason).toBe("gate-history-unreadable");
    expect(assessParentGate({ failedSha: SHA, history: hist([SHA, PARENT, "failure"]) }).reason).toBe("gate-history-unreadable");
    expect(assessParentGate({ failedSha: SHA, history: hist([SHA, null, "failure"]) }).reason).toBe("no-parent-commit");
    const red = assessParentGate({
      failedSha: SHA,
      history: hist([SHA, PARENT, "failure"], [PARENT, "e".repeat(40), "failure"], ["e".repeat(40), null, "success"]),
    });
    expect(red).toEqual({ ok: false, reason: "parent-gate-red", lastGreen: "e".repeat(40) });
  });

  test("a push run gap between the last green sha and the failure flags the range", () => {
    const got = assessParentGate({
      failedSha: SHA,
      history: hist([SHA, PARENT, "failure"], [PARENT, "e".repeat(40), "missing"], ["e".repeat(40), null, "success"]),
    });
    expect(got.reason).toBe("culprit-unclear");
    expect(got.flag).toEqual({
      lastGreen: "e".repeat(40),
      sha: SHA,
      suspects: [
        { sha: PARENT, state: "missing" },
        { sha: SHA, state: "failed-here" },
      ],
    });
  });

  test("the open revert cap counts every revert/ pull request except this commit's own branch", () => {
    const history = hist([SHA, PARENT, "failure"], [PARENT, null, "success"]);
    expect(decideRevertGuard({ failedSha: SHA, history, openReverts: [] })).toEqual({ action: "revert", lastGreen: PARENT });
    expect(decideRevertGuard({ failedSha: SHA, history, openReverts: [{ number: 9, headRefName: `revert/${"f".repeat(40)}` }] })).toEqual({
      action: "skip",
      reason: "revert-pr-open",
      openNumbers: [9],
    });
    expect(decideRevertGuard({ failedSha: SHA, history, openReverts: [{ number: 9, headRefName: "revert/selftest-5" }] }).reason).toBe("revert-pr-open");
    expect(decideRevertGuard({ failedSha: SHA, history, openReverts: [{ number: 9, headRefName: revertBranch(SHA) }] }).action).toBe("revert");
    expect(decideRevertGuard({ failedSha: SHA, history, openReverts: null as never }).reason).toBe("open-reverts-unreadable");
    expect(decideRevertGuard({ failedSha: SHA, history: null as never, openReverts: [] }).reason).toBe("gate-history-unreadable");
  });

  test("a culprit with no push run and four red commits after it gives 0 reverts and 1 flag", () => {
    const [g, c, d1, d2, d3, d4] = ["1", "2", "3", "4", "5", "6"].map((ch) => ch.repeat(40)) as [string, string, string, string, string, string];
    const nodes = [
      gnode(d4, d3, [gsuite("merge_group", "SUCCESS"), gsuite("push", "FAILURE")]),
      gnode(d3, d2, [gsuite("merge_group", "SUCCESS"), gsuite("push", "FAILURE")]),
      gnode(d2, d1, [gsuite("merge_group", "SUCCESS"), gsuite("push", "FAILURE")]),
      gnode(d1, c, [gsuite("merge_group", "SUCCESS"), gsuite("push", "FAILURE")]),
      gnode(c, g, [gsuite("merge_group", "SUCCESS")]),
      gnode(g, "0".repeat(40), [gsuite("merge_group", "SUCCESS"), gsuite("push", "SUCCESS")]),
    ];
    const read = fakeRead(nodes);
    let reverts = 0;
    let opened = 0;
    const issues: { number: number; title: string }[] = [];
    for (const failedSha of [d1, d2, d3, d4]) {
      const history = collectGateHistory({ repo: "o/r", failedSha, read });
      const guard = decideRevertGuard({ failedSha, history, openReverts: [] });
      const decision = decide({ mode: "push", gate: "failure", message: "feat: x", openPr: false, guard });
      if (decision.action === "revert") reverts += 1;
      expect(decision).toMatchObject({ action: "skip", reason: "culprit-unclear" });
      const outcome = planFlag(decision.flag, issues, "https://github.com/o/r/actions/runs/1");
      if (outcome.action === "open") {
        opened += 1;
        issues.push({ number: 100 + opened, title: outcome.title });
      } else {
        expect(outcome.number).toBe(101);
      }
    }
    expect(reverts).toBe(0);
    expect(opened).toBe(1);
    expect(issues[0]?.title).toBe(`auto-revert: main red, culprit unclear (${g.slice(0, 12)}..${d1.slice(0, 12)})`);
    const flag = decideRevertGuard({ failedSha: d4, history: collectGateHistory({ repo: "o/r", failedSha: d4, read }), openReverts: [] }).flag;
    expect(flag.suspects.map((row: { sha: string }) => row.sha)).toEqual([d3, d2, d1, c, d4]);
    expect(flagAnnotation(flag)).toBe(
      `::error::auto-revert skipped, culprit unclear: last green push CI Gate is ${g}, suspect range ${g.slice(0, 12)}..${d4.slice(0, 12)} (5 commits)`,
    );
  });

  test("gate history reads the parent first and stops at the first green push gate", () => {
    const [a, b2, c, d] = ["1", "2", "3", "4"].map((ch) => ch.repeat(40)) as [string, string, string, string];
    const nodes = [
      gnode(a, b2, [gsuite("push", "FAILURE")]),
      gnode(b2, c, [gsuite("push", "SUCCESS")]),
      gnode(c, d, [gsuite("push", "SUCCESS")]),
      gnode(d, null, [gsuite("push", "SUCCESS")]),
    ];
    const calls: string[] = [];
    const rows = collectGateHistory({ repo: "o/r", failedSha: a, read: fakeRead(nodes, calls) });
    expect(rows?.map((row) => row.sha)).toEqual([a, b2]);
    expect(calls.length).toBe(2);
    expect(collectGateHistory({ repo: "o/r", failedSha: "9".repeat(40), read: fakeRead(nodes) })).toBeNull();
    expect(collectGateHistory({ repo: "o/r", failedSha: a, read: () => '{"data":{"repository":{"object":null}}}' })).toBeNull();
  });

  test("gate history walks past a batch of five and ends at the window end without a green", () => {
    const ids = Array.from({ length: 9 }, (_, i) => (i + 1).toString(16).repeat(40));
    const nodes = ids.map((id, i) => gnode(id, ids[i + 1] ?? null, [gsuite("push", "FAILURE")]));
    const calls: string[] = [];
    const rows = collectGateHistory({ repo: "o/r", failedSha: ids[0] ?? "", read: fakeRead(nodes, calls) });
    expect(rows?.length).toBe(9);
    expect(calls.length).toBe(3);
    const got = decideRevertGuard({ failedSha: ids[0] ?? "", history: rows as never, openReverts: [] });
    expect([got.action, got.reason, got.flag]).toEqual(["skip", "parent-gate-red", undefined]);
  });

  test("flag issue text names the last green sha and the suspects, and dedupes on the last green sha", () => {
    const flag = {
      lastGreen: "1".repeat(40),
      sha: SHA,
      suspects: [
        { sha: PARENT, state: "missing" },
        { sha: SHA, state: "failed-here" },
      ],
    };
    expect(flagTitle(flag)).toBe("auto-revert: main red, culprit unclear (111111111111..aaaaaaaaaaaa)");
    const body = flagBody(flag, "https://github.com/o/r/actions/runs/1");
    expect(body).toContain(`Last green push CI Gate: ${"1".repeat(40)}`);
    expect(body).toContain(`- ${PARENT} push CI Gate: missing`);
    expect(body).toContain(`- ${SHA} failed in this run`);
    expect(flagSummary(flag, { action: "exists", number: 7 })).toContain("issue #7 already open");
    expect(flagSummary(flag, { action: "open" })).toContain("issue opened");
    for (const text of [body, flagSummary(flag, { action: "open" }), flagAnnotation(flag), flagTitle(flag)]) {
      expect(text.includes("\u2014")).toBe(false);
    }
    expect(findFlagIssue([{ number: 5, title: "other" }], flag)).toBeNull();
    expect(findFlagIssue([{ number: 9, title: flagTitle({ ...flag, sha: "9".repeat(40) }) }, { number: 6, title: flagTitle(flag) }], flag)?.number).toBe(6);
    expect(findFlagIssue([{ number: 9, title: flagTitle({ lastGreen: "2".repeat(40), sha: SHA }) }], flag)).toBeNull();
    expect(planFlag(flag, [{ number: 4, title: flagTitle(flag) }], "").action).toBe("exists");
    expect(planFlag(flag, [], "").action).toBe("open");
  });

  test("guard queries are GraphQL with a bounded window and the revert refs prefix", () => {
    const chain = gateChainArgs("o/r", SHA);
    expect(chain.slice(0, 3)).toEqual(["api", "graphql", "--raw-field"]);
    expect(chain).toContain(`sha=${SHA}`);
    expect(chain).toContain("n=26");
    expect(() => gateChainArgs("o/r", "nothex")).toThrow();
    const states = gateStatesArgs("o/r", [SHA, PARENT]);
    expect(states[3]).toContain(`c0:object(oid:"${SHA}")`);
    expect(states[3]).toContain(`c1:object(oid:"${PARENT}")`);
    expect(states[3]).toContain('filterBy:{checkName:"CI Gate"}');
    expect(() => gateStatesArgs("o/r", [])).toThrow();
    expect(() => gateStatesArgs("o/r", Array(6).fill(SHA))).toThrow();
    expect(() => gateStatesArgs("o/r", ['x" ) { id }'])).toThrow();
    expect(openRevertRefsArgs("o/r")[3]).toContain('refPrefix:"refs/heads/revert/"');
    expect(openRevertRefsArgs("o/r")).not.toContain("after=abc");
    expect(openRevertRefsArgs("o/r", "abc")).toContain("after=abc");
    expect(openIssuesArgs("o/r")[3]).toContain("issues(states:OPEN");
    for (const args of [chain, states, openRevertRefsArgs("o/r"), openIssuesArgs("o/r")]) {
      expect(args.some((arg) => arg.startsWith("/") || arg.includes("repos/"))).toBe(false);
    }
  });

  test("open revert pull requests come from the revert refs pages and ignore other branches", () => {
    const page = (nodes: unknown[]) => ({ data: { repository: { refs: { nodes } } } });
    expect(
      openRevertPulls([
        page([
          { name: SHA, associatedPullRequests: { nodes: [{ number: 12, headRefName: `revert/${SHA}` }] } },
          { name: "e", associatedPullRequests: { nodes: [] } },
        ]),
        page([{ name: "x", associatedPullRequests: { nodes: [{ number: 13, headRefName: "feature/x" }] } }]),
      ]),
    ).toEqual([{ number: 12, headRefName: `revert/${SHA}` }]);
    expect(openRevertPulls([null, {}])).toEqual([]);
  });
});

describe("workflow file", () => {
  const yml = readFileSync(join(ROOT, ".github/workflows/autorevert.yml"), "utf8");
  const script = readFileSync(SCRIPT, "utf8");

  test("pins checkout, drops credentials, and keeps write scopes on the job", () => {
    expect(yml).not.toMatch(/pull_request_target|workflow_run|id-token:|secrets\./);
    expect(yml).not.toMatch(/--admin|--force/);
    const uses = [...yml.matchAll(/^ {8}uses: (\S+)/gm)].map((match) => match[1] ?? "");
    expect(uses).toEqual(["actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"]);
    expect(yml.split("persist-credentials: false").length - 1).toBe(uses.length);
    const top = yml.split(/^jobs:\n/m)[0] ?? "";
    expect(top).toMatch(/^ {2}push:\n {4}branches: \[main\]\n/m);
    expect(top).toMatch(/^ {2}group: autorevert-\$\{\{ github\.repository \}\}-\$\{\{ github\.sha \}\}\n/m);
    expect(top).not.toContain("github.run_id");
    expect(top).toMatch(/^ {2}cancel-in-progress: false\n/m);
    expect(top).toMatch(/^ {2}workflow_dispatch:\n/m);
    expect(top).toContain("selftest:");
    expect(top).not.toMatch(/^ {2}pull_request:/m);
    expect(top).toMatch(/permissions:\n {2}contents: read\n/);
    expect(top).not.toMatch(/contents: write|pull-requests:|actions: write/);
    const job = yml.split(/^jobs:\n/m)[1] ?? "";
    expect(job).toContain("github.event.inputs.selftest == 'true' && github.ref == 'refs/heads/main'");
    expect(job).toMatch(/contents: write\n {6}pull-requests: write\n {6}actions: write\n {6}issues: write\n/);
    expect(job).toContain("timeout-minutes: 75");
    // The only dispatch is ci.yml on this pull request's merge queue ref, which
    // closes the merge_group trigger gap for GITHUB_TOKEN-enqueued entries.
    expect(script.split('"workflow", "run"').length - 1).toBe(1);
    expect(script).toContain('return ["workflow", "run", "ci.yml", "--repo", assertRepo(repo), "--ref", ref];');
    expect(script).toContain("refusing to dispatch outside a merge queue ref");
    expect(script).toContain("approveRunArgs");
    expect(script).toContain('["revert", "--no-edit", cfg.sha]');
    expect(script).toContain('["commit", "--allow-empty", "-m", SELFTEST_SUBJECT]');
    expect(script).toContain('export const CI_WORKFLOW = "ci.yml"');
    expect(script).not.toMatch(/pull_request_target|workflow_run:|id-token:/);
  });
});

describe("autorevert run", () => {
  test("a green CI Gate does not push when another job failed", () => {
    const repo = gitRepo();
    const fx = fixture([
      { match: "workflows/ci.yml/runs", responses: [runPayload(repo.sha)] },
      { match: "/jobs?", responses: [jobs("success")] },
    ]);
    const result = runCli(fx, repo, { MODE: "push" });
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(lines(fx.gitLog).some((line) => line.includes(" push "))).toBe(false);
    expect(result.stdout + result.stderr).not.toContain("test-token");
  }, T);

  test("a bot revert and an open revert pull request do not push", () => {
    for (const routes of [
      [
        { match: "workflows/ci.yml/runs", responses: [runPayload(SHA)] },
        { match: "/jobs?", responses: [jobs("failure")] },
        { match: "/commits/", responses: [json({ commit: { message: `Revert ${SHA}\n\n${BOT_MARKER}\n` } })] },
        { match: "pr list", responses: [json([])] },
      ],
      [
        { match: "workflows/ci.yml/runs", responses: [runPayload(SHA)] },
        { match: "/jobs?", responses: [jobs("failure")] },
        { match: "/commits/", responses: [json({ commit: { message: "feat: break\n" } })] },
        { match: "pr list", responses: [json([{ number: 3, headRefName: `revert/${SHA}` }])] },
      ],
    ]) {
      const repo = gitRepo();
      const fx = fixture(routes.map((route) => ({ ...route, responses: route.responses })));
      const result = runCli(fx, repo, { MODE: "push", SHA });
      expect(result.status, result.stderr + result.stdout).toBe(0);
      expect(lines(fx.gitLog).some((line) => line.includes(" push "))).toBe(false);
    }
  }, T);

  test("a red parent, an open revert pull request elsewhere, or an unreadable guard do not push", () => {
    const parentRed = [gnode(SHA, PARENT, []), gnode(PARENT, "e".repeat(40), [gsuite("push", "FAILURE")]), gnode("e".repeat(40), null, [gsuite("push", "SUCCESS")])];
    const green = [gnode(SHA, PARENT, []), gnode(PARENT, null, [gsuite("push", "SUCCESS")])];
    const base = [
      { match: "workflows/ci.yml/runs", responses: [runPayload(SHA)] },
      { match: "/jobs?", responses: [jobs("failure")] },
      { match: "/commits/", responses: [json({ commit: { message: "feat: break\n" } })] },
      { match: "pr list", responses: [json([])] },
    ];
    const cases: [string, ReturnType<typeof guardRoutes>, string][] = [
      ["parent-gate-red", guardRoutes(parentRed), "parent-gate-red"],
      [
        "revert-pr-open",
        guardRoutes(green, [{ name: "x", associatedPullRequests: { nodes: [{ number: 5, headRefName: `revert/${"f".repeat(40)}` }] } }]),
        "revert-pr-open",
      ],
      ["unreadable", [], "revert guard could not be read"],
    ];
    for (const [label, guard, reason] of cases) {
      const repo = gitRepo();
      const summary = join(mkdtempSync(join(tmpdir(), "autorevert-sum-")), "summary.md");
      writeFileSync(summary, "");
      const fx = fixture([...guard, ...base]);
      const result = runCli(fx, repo, { MODE: "push", SHA, GITHUB_STEP_SUMMARY: summary });
      expect(result.status, label + result.stderr + result.stdout).toBe(0);
      expect(result.stdout, label).toContain(reason);
      expect(readFileSync(summary, "utf8"), label).toContain("Auto-revert skipped");
      expect(lines(fx.gitLog).some((line) => line.includes(" push ")), label).toBe(false);
      expect(lines(fx.ghLog).join("\n"), label).not.toContain("issue create");
      expect(result.stdout + result.stderr).not.toContain("test-token");
    }
  }, T);

  test("a culprit with no push run is flagged once: annotation, summary, one issue, no push", () => {
    const g = "1".repeat(40);
    const nodes = [gnode(SHA, PARENT, []), gnode(PARENT, g, [gsuite("merge_group", "SUCCESS")]), gnode(g, null, [gsuite("push", "SUCCESS")])];
    const title = flagTitle({ lastGreen: g, sha: SHA });
    const run = (issueResponses: { status?: number; stdout?: string }[]) => {
      const repo = gitRepo();
      const summary = join(mkdtempSync(join(tmpdir(), "autorevert-sum-")), "summary.md");
      writeFileSync(summary, "");
      const fx = fixture([
        ...guardRoutes(nodes),
        { match: "issues(states", responses: issueResponses },
        { match: "issue create", responses: [{ status: 0, stdout: "https://github.com/o/r/issues/31\n" }] },
        { match: "workflows/ci.yml/runs", responses: [runPayload(SHA)] },
        { match: "/jobs?", responses: [jobs("failure")] },
        { match: "/commits/", responses: [json({ commit: { message: "feat: break\n" } })] },
        { match: "pr list", responses: [json([])] },
      ]);
      const result = runCli(fx, repo, { MODE: "push", SHA, RUN_URL: "https://github.com/o/r/actions/runs/77", GITHUB_STEP_SUMMARY: summary });
      return { result, fx, summary: readFileSync(summary, "utf8") };
    };
    const issues = (rows: { number: number; title: string }[]) => json({ data: { repository: { issues: { nodes: rows } } } });
    const first = run([issues([]), issues([{ number: 31, title }])]);
    expect(first.result.status, first.result.stderr + first.result.stdout).toBe(0);
    expect(first.result.stdout).toContain(`::error::auto-revert skipped, culprit unclear: last green push CI Gate is ${g}`);
    expect(first.result.stdout).toContain("opened https://github.com/o/r/issues/31");
    expect(lines(first.fx.ghLog).filter((line) => line.startsWith("issue create")).length).toBe(1);
    expect(lines(first.fx.ghLog).join("\n")).toContain(title);
    expect(lines(first.fx.ghLog).join("\n")).not.toContain("issue close");
    expect(lines(first.fx.gitLog).some((line) => line.includes(" push "))).toBe(false);
    expect(first.summary).toContain("Auto-revert skipped: culprit unclear");
    expect(first.summary).toContain(g);
    expect(first.summary).toContain("issue opened");
    expect(first.result.stdout + first.result.stderr).not.toContain("test-token");
    const again = run([issues([{ number: 31, title }])]);
    expect(again.result.status).toBe(0);
    expect(lines(again.fx.ghLog).some((line) => line.startsWith("issue create"))).toBe(false);
    expect(again.summary).toContain("issue #31 already open");
    const race = run([issues([]), issues([{ number: 30, title }, { number: 31, title }])]);
    expect(lines(race.fx.ghLog).join("\n")).toContain("issue close 31");
  }, T);

  test("a missing CI Gate fails closed without pushing", () => {
    const repo = gitRepo();
    const fx = fixture([{ match: "workflows/ci.yml/runs", responses: [json({ workflow_runs: [] })] }]);
    const result = runCli(fx, repo, { MODE: "push", AUTOREVERT_DELAYS: "0 0" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("did not finish");
    expect(lines(fx.gitLog).some((line) => line.includes(" push "))).toBe(false);
    expect(result.stdout + result.stderr).not.toContain("test-token");
  }, T);

  test("a failed CI Gate reverts, pushes only the revert ref, and queues the pull request", () => {
    const repo = gitRepo();
    const branch = `revert/${repo.sha}`;
    const fx = fixture([
      ...guardRoutes([gnode(repo.sha, PARENT, []), gnode(PARENT, null, [gsuite("push", "SUCCESS")])]),
      { match: "/pulls", responses: [json([{ number: 7 }])] },
      { match: "/commits/", responses: [json({ commit: { message: "feat: break\n" } })] },
      { match: "workflows/ci.yml/runs", responses: [runPayload(repo.sha)] },
      {
        match: "/jobs?",
        responses: [
          json({
            jobs: [
              { name: "CI Gate", status: "completed", conclusion: "failure" },
              { name: "Secret scan (diff)", status: "completed", conclusion: "failure" },
            ],
          }),
        ],
      },
      { match: "pr list", responses: [json([])] },
      { match: "auth setup-git", responses: [{ status: 0 }] },
      { match: "pr create", responses: [{ status: 0, stdout: "https://github.com/o/r/pull/99\n" }] },
      { match: "pr merge", responses: [{ status: 0 }] },
      { match: "pullRequest(number", responses: [queuedView(), mergedView()] },
      { match: "refPrefix", responses: [emptyRefs] },
      { match: "pr comment", responses: [{ status: 0 }] },
    ]);
    const result = runCli(fx, repo, { MODE: "push" });
    expect(result.status, result.stderr + result.stdout).toBe(0);
    const gitLog = lines(fx.gitLog).join("\n");
    expect(gitLog).toContain("revert --no-edit");
    expect(gitLog).toContain(`push origin HEAD:refs/heads/${branch}`);
    expect(gitLog).not.toContain("--force");
    const message = spawnSync("git", ["-C", repo.dir, "log", "-1", "--format=%B", branch], { encoding: "utf8" });
    expect(isBotRevertMessage(message.stdout)).toBe(true);
    const ghLog = lines(fx.ghLog).join("\n");
    expect(ghLog).toContain("pr merge 99 --repo o/r --auto --squash");
    expect(ghLog).toContain("pr comment 7");
    expect(ghLog).toContain(ROTATION_NOTICE);
    expect(ghLog).not.toContain("workflow run");
    expect(ghLog).not.toContain("--admin");
    expect(ghLog).not.toContain("test-token");
    expect(result.stdout + result.stderr).not.toContain("test-token");
  }, T);

  test("selftest pushes an empty commit and does not revert main", () => {
    const repo = gitRepo();
    const before = repo.sha;
    const fx = fixture([
      { match: "auth setup-git", responses: [{ status: 0 }] },
      { match: "pr create", responses: [{ status: 0, stdout: "https://github.com/o/r/pull/100\n" }] },
      { match: "pr merge", responses: [{ status: 0 }] },
      { match: "pullRequest(number", responses: [queuedView(), mergedView()] },
      { match: "refPrefix", responses: [emptyRefs] },
    ]);
    const result = runCli(fx, repo, {
      MODE: "selftest",
      RUN_ID: "44",
      RUN_URL: "https://github.com/o/r/actions/runs/44",
    });
    expect(result.status, result.stderr + result.stdout).toBe(0);
    const main = spawnSync("git", ["-C", repo.dir, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim();
    expect(main).toBe(before);
    const subject = spawnSync("git", ["-C", repo.dir, "log", "-1", "--format=%s", "revert/selftest-44"], {
      encoding: "utf8",
    }).stdout.trim();
    expect(subject).toBe(SELFTEST_SUBJECT);
    const gitLog = lines(fx.gitLog).join("\n");
    expect(gitLog).toContain("commit --allow-empty -m chore: autorevert selftest");
    expect(gitLog).toContain("push origin HEAD:refs/heads/revert/selftest-44");
    const ghLog = lines(fx.ghLog).join("\n");
    expect(ghLog).toContain("--auto --squash");
    expect(ghLog).not.toContain("pr comment");
    expect(ghLog).not.toContain("/pulls");
  }, T);
});

describe("approve and enqueue", () => {
  test("commands approve by run id, read the pull request, and enqueue by node id", () => {
    expect(approveRunArgs("o/r", 5)).toEqual(["api", "-X", "POST", "repos/o/r/actions/runs/5/approve"]);
    expect(headRunsArgs("o/r", HEAD)).toEqual(["api", "repos/o/r/actions/runs?head_sha=" + HEAD + "&per_page=100"]);
    expect(() => approveRunArgs("o/r", 0)).toThrow();
    expect(() => headRunsArgs("o/r", "main")).toThrow();
    const enqueue = enqueueArgs("PR_kwDOtest");
    expect(enqueue.join(" ")).toContain("enqueuePullRequest(input:{pullRequestId:$id})");
    expect(enqueue).toContain("id=PR_kwDOtest");
    expect(() => enqueueArgs('PR x"')).toThrow();
    expect(pullStateArgs(9, "o/r")).toContain("number=9");
    expect(() => pullStateArgs(0, "o/r")).toThrow();
    const flat = [...approveRunArgs("o/r", 5), ...enqueue, ...pullStateArgs(9, "o/r")].join(" ");
    expect(flat).not.toMatch(/--admin|--force|(^| )-f( |$)/);
    expect(parseDelays(DEFAULT_SETTLE_DELAYS, 80).length).toBeLessThanOrEqual(80);
    expect(() => parseDelays(DEFAULT_SETTLE_DELAYS)).toThrow();
  });

  test("only runs on the head sha that wait for approval are approved", () => {
    const runs = {
      workflow_runs: [
        { ...OWN_RUN, id: 1, head_sha: HEAD, status: "completed", conclusion: "action_required" },
        { ...OWN_RUN, id: 2, head_sha: HEAD, status: "waiting", conclusion: null },
        { ...OWN_RUN, id: 3, head_sha: HEAD, status: "completed", conclusion: "success" },
        { ...OWN_RUN, id: 4, head_sha: HEAD, status: "in_progress", conclusion: null },
        { ...OWN_RUN, id: 5, head_sha: "d".repeat(40), status: "completed", conclusion: "action_required" },
      ],
    };
    expect(runsNeedingApproval(runs, HEAD, "o/r")).toEqual([1, 2]);
    expect(runsNeedingApproval({}, HEAD, "o/r")).toEqual([]);
    expect(runsNeedingApproval(null, HEAD, "o/r")).toEqual([]);
  });

  test("settle decision waits until green, then enqueues, and stops on closed or conflicts", () => {
    const pull = (patch: Record<string, unknown>) => ({ ...OWN_PULL, state: "OPEN", merged: false, isInMergeQueue: false, mergeStateStatus: "BLOCKED", ...patch });
    expect(settleDecision(pull({})).action).toBe("wait");
    expect(settleDecision(pull({ mergeStateStatus: "BEHIND" })).action).toBe("wait");
    expect(settleDecision(pull({ mergeStateStatus: "CLEAN" })).action).toBe("enqueue");
    expect(settleDecision(pull({ mergeStateStatus: "UNSTABLE" })).action).toBe("enqueue");
    expect(settleDecision(pull({ mergeStateStatus: "CLEAN", isInMergeQueue: true }))).toEqual({ action: "done", reason: "in-merge-queue" });
    expect(settleDecision(pull({ state: "MERGED", merged: true })).reason).toBe("merged");
    expect(settleDecision(pull({ state: "CLOSED" })).action).toBe("stop");
    expect(settleDecision(pull({ mergeStateStatus: "DIRTY" })).action).toBe("stop");
    expect(settleDecision(null).action).toBe("wait");
  });

  test("runs from a fork, a pull_request_target event, or a non-bot actor are never approved", () => {
    const waiting = { head_sha: HEAD, status: "completed", conclusion: "action_required" };
    const own = { ...OWN_RUN, ...waiting, id: 1 };
    const fork = { ...OWN_RUN, ...waiting, id: 2, head_repository: { full_name: "someone/r" } };
    const target = { ...OWN_RUN, ...waiting, id: 3, event: "pull_request_target" };
    const outsider = { ...OWN_RUN, ...waiting, id: 4, actor: { login: "outside-contributor" } };
    expect(runsNeedingApproval({ workflow_runs: [own, fork, target, outsider] }, HEAD, "o/r")).toEqual([1]);
    expect(runsNeedingApproval({ workflow_runs: [fork] }, HEAD, "o/r")).toEqual([]);
    expect(runsNeedingApproval({ workflow_runs: [target] }, HEAD, "o/r")).toEqual([]);
    expect(runsNeedingApproval({ workflow_runs: [outsider] }, HEAD, "o/r")).toEqual([]);
    expect(runsNeedingApproval({ workflow_runs: [{ ...own, repository: { full_name: "someone/r" } }] }, HEAD, "o/r")).toEqual([]);
    expect(runsNeedingApproval({ workflow_runs: [{ ...own, head_branch: "feature/not-a-revert" }] }, HEAD, "o/r")).toEqual([]);
    expect(runsNeedingApproval({ workflow_runs: [{ ...waiting, id: 7 }] }, HEAD, "o/r")).toEqual([]);
    expect(runsNeedingApproval({ workflow_runs: [own] }, HEAD)).toEqual([]);
  });

  test("settle decision stops a cross-repo, non-revert, or non-bot pull request before enqueue", () => {
    const green = { ...OWN_PULL, state: "OPEN", merged: false, isInMergeQueue: false, mergeStateStatus: "CLEAN" };
    expect(settleDecision(green).action).toBe("enqueue");
    expect(settleDecision({ ...green, author: { login: "app/github-actions" } }).action).toBe("enqueue");
    expect(settleDecision({ ...green, isCrossRepository: true })).toEqual({ action: "stop", reason: "cross-repository" });
    expect(settleDecision({ ...green, isCrossRepository: undefined }).action).toBe("stop");
    expect(settleDecision({ ...green, headRefName: "feature/not-a-revert" })).toEqual({ action: "stop", reason: "not-revert-branch" });
    expect(settleDecision({ ...green, author: { login: "outside-contributor" } })).toEqual({ action: "stop", reason: "not-bot-author" });
    expect(settleDecision({ ...green, author: null }).action).toBe("stop");
    expect(settleDecision({ ...green, isInMergeQueue: true, isCrossRepository: true }).action).toBe("stop");
  });

  for (const [label, patch] of [
    ["cross-repo", { isCrossRepository: true }],
    ["non-revert branch", { headRefName: "feature/not-a-revert" }],
    ["non-bot author", { author: { login: "outside-contributor" } }],
  ] as [string, Record<string, unknown>][]) {
    test(`a ${label} pull request is neither approved nor enqueued`, () => {
      const repo = gitRepo();
      const fx = fixture(
        selftestRoutes([
          { match: "pullRequest(number", responses: [pullView({ ...patch, mergeStateStatus: "CLEAN" })] },
          { match: "actions/runs?head_sha", responses: [pendingRuns(31)] },
          { match: "/approve", responses: [{ status: 0, stdout: "{}" }] },
          { match: "enqueuePullRequest", responses: [{ status: 0, stdout: "{}" }] },
        ]),
      );
      const result = runCli(fx, repo, { ...selftestEnv, AUTOREVERT_SETTLE_DELAYS: "0 0" });
      expect(result.status).toBe(1);
      const ghLog = lines(fx.ghLog).join("\n");
      expect(ghLog).not.toContain("/approve");
      expect(ghLog).not.toContain("enqueuePullRequest");
      expect(result.stdout).toContain("stopped: pull 100");
    }, T);
  }

  const selftestRoutes = (settle: { match: string; responses: { status?: number; stdout?: string; stderr?: string }[] }[]) => [
    { match: "auth setup-git", responses: [{ status: 0 }] },
    { match: "pr create", responses: [{ status: 0, stdout: "https://github.com/o/r/pull/100\n" }] },
    { match: "pr merge", responses: [{ status: 0 }] },
    ...settle,
    { match: "refPrefix", responses: [emptyRefs] },
    { match: "pr close", responses: [{ status: 0 }] },
  ];
  const selftestEnv = { MODE: "selftest", RUN_ID: "44", RUN_URL: "https://github.com/o/r/actions/runs/44", AUTOREVERT_SETTLE_DELAYS: "0 0 0 0" };

  test("selftest approves pending runs, waits for green, enqueues, and logs the response", () => {
    const repo = gitRepo();
    const fx = fixture(
      selftestRoutes([
        { match: "pullRequest(number", responses: [pullView(), pullView(), pullView({ mergeStateStatus: "CLEAN" }), queuedView(), mergedView()] },
        { match: "actions/runs?head_sha", responses: [pendingRuns(11, 12), json({ workflow_runs: [] })] },
        { match: "/approve", responses: [{ status: 0, stdout: "{}" }] },
        {
          match: "enqueuePullRequest",
          responses: [{ status: 0, stdout: '{"data":{"enqueuePullRequest":{"mergeQueueEntry":{"id":"E1","state":"QUEUED","position":1}}}}' }],
        },
      ]),
    );
    const result = runCli(fx, repo, selftestEnv);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    const ghLog = lines(fx.ghLog).join("\n");
    expect(ghLog).toContain("api -X POST repos/o/r/actions/runs/11/approve");
    expect(ghLog).toContain("api -X POST repos/o/r/actions/runs/12/approve");
    expect(lines(fx.ghLog).filter((line) => line.includes("enqueuePullRequest")).length).toBe(1);
    expect(ghLog).toContain("pr merge 100 --repo o/r --auto --squash");
    expect(ghLog).not.toContain("workflow run");
    expect(ghLog).not.toContain("--admin");
    expect(result.stdout).toContain("approved run 11");
    expect(result.stdout).toContain("enqueuePullRequest response: ");
    expect(result.stdout).toContain("QUEUED");
    expect(result.stdout).toContain("settled: pull 100 merged");
    expect(result.stdout + result.stderr).not.toContain("test-token");
  }, T);

  test("a pull request auto-merge already queued is not enqueued again", () => {
    const repo = gitRepo();
    const fx = fixture(selftestRoutes([{ match: "pullRequest(number", responses: [pullView(), queuedView(), mergedView()] }, { match: "actions/runs?head_sha", responses: [json({ workflow_runs: [] })] }]));
    const result = runCli(fx, repo, selftestEnv);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(lines(fx.ghLog).some((line) => line.includes("enqueuePullRequest"))).toBe(false);
  }, T);

  test("a refused enqueue is logged, retried, and fails the job when the pull request never queues", () => {
    const repo = gitRepo();
    const fx = fixture(
      selftestRoutes([
        { match: "pullRequest(number", responses: [pullView({ mergeStateStatus: "CLEAN" })] },
        { match: "actions/runs?head_sha", responses: [json({ workflow_runs: [] })] },
        { match: "enqueuePullRequest", responses: [{ status: 1, stderr: "Resource not accessible by integration" }] },
      ]),
    );
    const result = runCli(fx, repo, { ...selftestEnv, AUTOREVERT_SETTLE_DELAYS: "0 0" });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("enqueuePullRequest failed: Resource not accessible by integration");
    expect(lines(fx.ghLog).filter((line) => line.includes("enqueuePullRequest")).length).toBe(2);
    expect(result.stderr).toContain("did not merge through the queue (timeout)");
    expect(result.stdout + result.stderr).not.toContain("test-token");
  }, T);

  const QUEUE_SHA = "e".repeat(40);
  const QUEUE_REF = "gh-readonly-queue/main/pr-100-" + "f".repeat(40);
  // The real GraphQL shape: refs(refPrefix: "refs/heads/gh-readonly-queue/main/") strips the prefix.
  const QUEUE_NAME = "pr-100-" + "f".repeat(40);
  const refsView = (name = QUEUE_NAME, oid = QUEUE_SHA) =>
    json({ data: { repository: { refs: { nodes: [{ name, target: { oid } }] } } } });

  test("the queue ref query prefix ends with a slash and names come back stripped", () => {
    const args = queueRefsArgs("o/r", 100);
    expect(args).toContain("prefix=refs/heads/gh-readonly-queue/main/");
    expect(args.find((arg) => arg.startsWith("prefix="))!.endsWith("/")).toBe(true);
    expect(args.find((arg) => arg.startsWith("query="))).toContain("refs(refPrefix:$prefix,first:100)");
  });

  test("queue ref lookup matches only this pull request merge queue ref, in every name shape", () => {
    const want = { ref: QUEUE_REF, sha: QUEUE_SHA };
    for (const name of [QUEUE_NAME, "main/" + QUEUE_NAME, QUEUE_REF, "refs/heads/" + QUEUE_REF]) {
      expect(queueRefFor(JSON.parse(refsView(name).stdout), 100), name).toEqual(want);
    }
    for (const name of [
      "pr-1000-" + "f".repeat(40),
      "pr-99-" + "f".repeat(40),
      "main/pr-1000-" + "f".repeat(40),
      "master/pr-100-" + "f".repeat(40),
      "gh-readonly-queue/main/pr-1000-" + "f".repeat(40),
      "gh-readonly-queue/master/pr-100-" + "f".repeat(40),
      "gh-readonly-queue/x",
      "x",
      "f".repeat(40),
      "pr-100-zzz",
      "main/pr-100-zzz",
    ]) {
      expect(queueRefFor(JSON.parse(refsView(name).stdout), 100), name).toBeNull();
    }
    expect(queueRefFor(JSON.parse(refsView(QUEUE_NAME, "zz").stdout), 100)).toBeNull();
    expect(queueRefFor({}, 100)).toBeNull();
    expect(dispatchQueueArgs("o/r", QUEUE_REF)).toEqual(["workflow", "run", "ci.yml", "--repo", "o/r", "--ref", QUEUE_REF]);
    for (const bad of [
      "main",
      "revert/selftest-44",
      "gh-readonly-queue/x",
      "gh-readonly-queue/main/pr-100-zzz",
      "gh-readonly-queue/main/pr-0-" + "f".repeat(40),
      "gh-readonly-queue/master/pr-100-" + "f".repeat(40),
      "refs/heads/gh-readonly-queue/main/pr-100-" + "f".repeat(40),
      "main/" + QUEUE_NAME,
      QUEUE_NAME,
      QUEUE_REF + ";x",
    ]) {
      expect(() => dispatchQueueArgs("o/r", bad), bad).toThrow();
    }
  });

  test("queue poll settings are four bounded whole numbers", () => {
    expect(parseQueuePoll("5 20 1500 400")).toEqual({ fast: 5, slow: 20, watch: 1500, passes: 400 });
    for (const bad of ["", "5 20 1500", "5 20 1500 0", "a 20 1500 400", "61 20 1500 400", "5 20 1500 9999"]) {
      expect(() => parseQueuePoll(bad), bad).toThrow();
    }
  });

  test("only a merge_group run or a dispatched run that is queued, running or successful counts as started", () => {
    const ci = (event: string, head = QUEUE_SHA, path = ".github/workflows/ci.yml") => ({ head_sha: head, event, path });
    const dispatched = (status: string, conclusion: string | null = null) => ({ ...ci("workflow_dispatch"), status, conclusion });
    expect(queueChecksStarted({ workflow_runs: [ci("merge_group")] }, QUEUE_SHA)).toBe(true);
    expect(queueChecksStarted({ workflow_runs: [{ ...ci("merge_group"), status: "completed", conclusion: "failure" }] }, QUEUE_SHA)).toBe(true);
    for (const status of ["queued", "in_progress", "waiting", "pending", "requested"]) {
      expect(queueChecksStarted({ workflow_runs: [dispatched(status)] }, QUEUE_SHA), status).toBe(true);
    }
    expect(queueChecksStarted({ workflow_runs: [dispatched("completed", "success")] }, QUEUE_SHA)).toBe(true);
    for (const conclusion of ["failure", "cancelled", "skipped", "timed_out", "startup_failure", null]) {
      expect(queueChecksStarted({ workflow_runs: [dispatched("completed", conclusion)] }, QUEUE_SHA), String(conclusion)).toBe(false);
    }
    expect(queueChecksStarted({ workflow_runs: [ci("merge_group", QUEUE_SHA, ".github/workflows/other.yml")] }, QUEUE_SHA)).toBe(false);
    expect(queueChecksStarted({ workflow_runs: [ci("pull_request")] }, QUEUE_SHA)).toBe(false);
    expect(queueChecksStarted({ workflow_runs: [ci("merge_group", "a".repeat(40))] }, QUEUE_SHA)).toBe(false);
    expect(queueChecksStarted({}, QUEUE_SHA)).toBe(false);
  });

  const dispatchRuns = (...states: [string, string | null][]) =>
    json({ workflow_runs: states.map(([status, conclusion]) => ({ head_sha: QUEUE_SHA, event: "workflow_dispatch", path: ".github/workflows/ci.yml", status, conclusion })) });
  // n polls in the queue, then merged.
  const queuedThenMerged = (n: number) => [...Array(n).fill(queuedView()), mergedView()];
  const queuedFixture = (runs: ReturnType<typeof json>[], refs = [refsView()], views = queuedThenMerged(20)) =>
    fixture(
      selftestRoutes([
        { match: "pullRequest(number", responses: views },
        { match: "refPrefix", responses: refs },
        { match: "actions/runs?head_sha=" + QUEUE_SHA, responses: runs },
        { match: "workflow run", responses: [{ status: 0 }] },
      ]),
    );
  const dispatchLines = (fx: ReturnType<typeof fixture>) => lines(fx.ghLog).filter((line) => line.startsWith("workflow run"));
  const closeLines = (fx: ReturnType<typeof fixture>) => lines(fx.ghLog).filter((line) => line.startsWith("pr close"));
  const runQueued = (fx: ReturnType<typeof fixture>, passes = 12) =>
    runCli(fx, gitRepo(), { ...selftestEnv, AUTOREVERT_QUEUE_POLL: "0 0 0 " + passes });

  test("a queued revert with no merge_group run gets ci.yml dispatched on the first poll, using the real ref shape", () => {
    const fx = queuedFixture([json({ workflow_runs: [] }), dispatchRuns(["in_progress", null])], [refsView()], queuedThenMerged(5));
    const result = runQueued(fx);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(dispatchLines(fx)).toEqual(["workflow run ci.yml --repo o/r --ref " + QUEUE_REF]);
    expect(result.stdout).toContain("dispatched ci.yml on " + QUEUE_REF + " at " + QUEUE_SHA + " (attempt 1)");
    expect(result.stdout).not.toContain("queue ref read failed");
    expect(result.stdout).toContain("settled: pull 100 merged");
    expect(closeLines(fx)).toEqual([]);
    // The first dispatch is on the first in-queue poll: one refs read before it.
    const log = lines(fx.ghLog);
    const firstRefs = log.findIndex((line) => line.includes("refPrefix"));
    const firstDispatch = log.findIndex((line) => line.startsWith("workflow run"));
    expect(log.slice(0, firstRefs).filter((line) => line.includes("pullRequest(number")).length).toBe(1);
    expect(firstDispatch).toBeGreaterThan(firstRefs);
  }, T);

  test("a queued revert whose queue sha already has a merge_group run is not dispatched", () => {
    const fx = queuedFixture([json({ workflow_runs: [{ head_sha: QUEUE_SHA, event: "merge_group", path: ".github/workflows/ci.yml" }] })], [refsView()], queuedThenMerged(3));
    const result = runQueued(fx);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(dispatchLines(fx)).toEqual([]);
    expect(result.stdout).toContain("queue checks running on " + QUEUE_SHA);
  }, T);

  test("a failed dispatched run is retried and a running one is left alone", () => {
    const failed = dispatchRuns(["completed", "failure"]);
    const fx = queuedFixture([json({ workflow_runs: [] }), failed, failed, failed, failed, failed, dispatchRuns(["completed", "failure"], ["in_progress", null])], [refsView()], queuedThenMerged(9));
    const result = runQueued(fx);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(dispatchLines(fx)).toEqual(["workflow run ci.yml --repo o/r --ref " + QUEUE_REF, "workflow run ci.yml --repo o/r --ref " + QUEUE_REF]);
    expect(result.stdout).toContain("(attempt 2)");
    expect(closeLines(fx)).toEqual([]);
  }, T);

  test("a cancelled dispatch is retried at most 3 times, then the bot closes its revert pull request and fails loudly", () => {
    const cancelled = dispatchRuns(["completed", "cancelled"]);
    const fx = queuedFixture([json({ workflow_runs: [] }), cancelled]);
    const result = runQueued(fx, 30);
    expect(result.status).toBe(1);
    expect(dispatchLines(fx).length).toBe(3);
    expect(result.stdout).toContain("(attempt 3)");
    expect(result.stdout).not.toContain("(attempt 4)");
    expect(result.stdout).toContain("giving up on pull 100: queue-checks-not-started");
    const closes = closeLines(fx);
    expect(closes.length).toBe(1);
    expect(closes[0]).toContain("pr close 100 --repo o/r --comment Auto-revert gave up and is closing this pull request: no ci.yml run started");
    expect(closes[0]).not.toContain("--delete-branch");
    expect(closes[0]).not.toContain("\u2014");
    expect(result.stderr).toContain("::error::revert pull request 100 did not merge through the queue (queue-checks-not-started)");
  }, T);

  test("a ref lookup that keeps failing is logged each time, then the bot gives up and closes the pull request", () => {
    const fx = fixture(
      selftestRoutes([
        { match: "pullRequest(number", responses: [queuedView()] },
        { match: "refPrefix", responses: [{ status: 1, stderr: "gh: refPrefix must end with a /" }] },
      ]),
    );
    const result = runQueued(fx, 30);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("queue ref read failed (1 in a row)");
    expect(result.stdout).toContain("queue ref read failed 6 times in a row, giving up");
    expect(dispatchLines(fx)).toEqual([]);
    expect(closeLines(fx).length).toBe(1);
  }, T);

  test("a pull request that drops out of the queue is re-enqueued twice at most, then closed", () => {
    const clean = pullView({ mergeStateStatus: "CLEAN" });
    const fx = fixture(
      selftestRoutes([
        { match: "pullRequest(number", responses: [clean, queuedView(), clean, queuedView(), clean, queuedView(), clean] },
        { match: "enqueuePullRequest", responses: [{ status: 0, stdout: "{}" }] },
        { match: "actions/runs?head_sha", responses: [json({ workflow_runs: [] })] },
      ]),
    );
    const result = runQueued(fx, 30);
    expect(result.status).toBe(1);
    expect(lines(fx.ghLog).filter((line) => line.includes("enqueuePullRequest")).length).toBe(3);
    expect(result.stdout).toContain("left the merge queue without merging");
    expect(result.stdout).toContain("(re-enqueue 2 of 2)");
    expect(result.stdout).toContain("enqueue cap reached");
    expect(result.stdout).toContain("giving up on pull 100: enqueue-cap");
    expect(closeLines(fx).length).toBe(1);
  }, T);

  test("a pull request stuck in the queue past the watch limit is closed", () => {
    const fx = queuedFixture([json({ workflow_runs: [{ head_sha: QUEUE_SHA, event: "merge_group", path: ".github/workflows/ci.yml" }] })], [refsView()], [queuedView()]);
    const result = runQueued(fx, 4);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("giving up on pull 100: queue-watch-timeout");
    expect(closeLines(fx).length).toBe(1);
  }, T);

  test("the bot never closes a pull request that is not its own revert", () => {
    const fx = fixture(
      selftestRoutes([{ match: "pullRequest(number", responses: [pullView({ headRefName: "feature/x", mergeStateStatus: "BLOCKED" })] }]),
    );
    const result = runQueued(fx, 4);
    expect(result.status).toBe(1);
    expect(closeLines(fx)).toEqual([]);
  }, T);

  test("a rebuilt merge group with a new queue sha is checked and dispatched again", () => {
    const nextSha = "b".repeat(40);
    const nextName = "pr-100-" + "c".repeat(40);
    const nextRef = "gh-readonly-queue/main/" + nextName;
    const fx = fixture(
      selftestRoutes([
        { match: "pullRequest(number", responses: queuedThenMerged(5) },
        { match: "refPrefix", responses: [refsView(), refsView(nextName, nextSha)] },
        { match: "actions/runs?head_sha=" + QUEUE_SHA, responses: [json({ workflow_runs: [] })] },
        {
          match: "actions/runs?head_sha=" + nextSha,
          responses: [
            json({ workflow_runs: [] }),
            json({ workflow_runs: [{ head_sha: nextSha, event: "workflow_dispatch", path: ".github/workflows/ci.yml", status: "queued", conclusion: null }] }),
          ],
        },
        { match: "workflow run", responses: [{ status: 0 }] },
      ]),
    );
    const result = runQueued(fx);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(dispatchLines(fx)).toEqual(["workflow run ci.yml --repo o/r --ref " + QUEUE_REF, "workflow run ci.yml --repo o/r --ref " + nextRef]);
  }, T);

  test("a queue ref of another pull request or a malformed one is never dispatched", () => {
    for (const name of ["pr-101-" + "f".repeat(40), "main/pr-101-" + "f".repeat(40), "gh-readonly-queue/x", "x"]) {
      const fx = queuedFixture([json({ workflow_runs: [] })], [refsView(name)], queuedThenMerged(3));
      const result = runQueued(fx);
      expect(result.status, result.stderr + result.stdout).toBe(0);
      expect(dispatchLines(fx), name).toEqual([]);
    }
  }, T);

  test("a refused --auto does not stop the settle loop", () => {
    const repo = gitRepo();
    const fx = fixture([
      { match: "auth setup-git", responses: [{ status: 0 }] },
      { match: "pr create", responses: [{ status: 0, stdout: "https://github.com/o/r/pull/100\n" }] },
      { match: "pr merge", responses: [{ status: 1, stderr: "auto merge is not allowed" }] },
      { match: "pullRequest(number", responses: [pullView({ mergeStateStatus: "CLEAN" }), queuedView(), mergedView()] },
      { match: "actions/runs?head_sha", responses: [json({ workflow_runs: [] })] },
      { match: "refPrefix", responses: [emptyRefs] },
      { match: "enqueuePullRequest", responses: [{ status: 0, stdout: "{}" }] },
    ]);
    const result = runCli(fx, repo, selftestEnv);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain("auto-merge not enabled: auto merge is not allowed");
  }, T);
});
