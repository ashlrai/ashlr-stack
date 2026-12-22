# Fleet commands

The fleet commands report on the Ashlr build fleet: dispatch lanes,
job outcomes, CI health and release lag. Lanes, pools and roles such as leader
and dispatcher are resource-agnostic — any connected model, company or runner
can hold them. Most read from `~/.ashlr-runs`; the GitHub-backed reports reach
GitHub through Locus. The report commands accept `--json` for a `schemaVersion 1` report.
`fleet-stream` instead emits newline-delimited JSON, or localhost SSE with `--sse`;
it does not accept `--json`. Sources are the `defineCommand` meta and args in
`packages/cli/src/commands/fleet-*.ts`, tested by
`packages/cli/src/commands/fleet-docs.test.ts`. Run
`stack <command> --help` for current syntax. `fleet-collisions`,
`fleet-sheet-status`, `fleet-slo` and `fleet-waste` also run nested as
`stack fleet collisions`, `stack fleet sheet-status`, `stack fleet slo`, and `stack fleet waste`.
The `fleet` summary (`fleet.ts`) and `worktree-disk` (`worktree-disk.ts`) are
listed here too, but that test only checks the `fleet-*.ts` files.

| Command | Purpose |
| --- | --- |
| `fleet` | Summarize repository CI, open PR counts (via Locus) and dispatcher lane status; hosts the nested `collisions`, `sheet-status`, `slo` and `waste` subcommands. |
| `fleet-act` | Preview fleet requests; `--apply` appends a v1 audit request for a dispatcher consumer. |
| `fleet-bets` | Score leader bets by joining queue ledger ids with dispatch state and job outcomes. |
| `fleet-collisions` | Rank touched files by open conflicting PR count from one repository's gh JSON. |
| `fleet-delivery-lag` | Report undeployed merged commits and merge wait from a read-only JSON fixture. |
| `fleet-freshness` | Report guardian status age, last job event age and oldest waiting job per lane. |
| `fleet-graph` | Emit schema-versioned fleet pool, job, and repository nodes and edges. |
| `fleet-gc` | Dry-run report classifying fleet worktrees as preserved or collect-candidates. |
| `fleet-lag` | Report per-repo commits since latest tag, tag age and median merge time for the last 20 PRs. |
| `fleet-lanes` | Report lane targets, running and queued work, and dispatch idle reasons. |
| `fleet-latency` | Report per-repo median and p90 open-to-merge seconds for PRs merged in the last six hours. |
| `fleet-match` | Map a job requirement to eligible fleet resources by role, capability, tier, quota and availability. |
| `fleet-reds` | List failed jobs and first failing tests in the latest completed schedule/push CI runs. |
| `fleet-sheet-status` | Report per-sheet last successful sync and staleness, or reconcile one failed execution. |
| `fleet-silent` | Name silent fleet failures in author, dispatch and job logs (read-only JSON). |
| `fleet-slo` | Compare per-repo six-hour merges, open-to-merge latency and conflicting PRs with fleet SLO targets. |
| `fleet-stream` | Translate fleet logs to typed NDJSON or localhost SSE. |
| `fleet-stuck` | List open PRs by merge state, age and auto-merge status with server/ and lockfile path hints. |
| `fleet-supply` | Report hourly launches, observed lane idle minutes, restock errors and UTF-8 queue splits. |
| `fleet-waste` | Report per-lane launches, empty finishes, precheck skips by code and unfinished jobs. |
| `worktree-disk` | Rank a repository's registered Git worktrees by allocated disk bytes, with merged and dirty state. See [Worktree disk report](#worktree-disk-report). |

## Flags

- **fleet**: `--json`, `--log` (dispatcher log, default
  `~/.ashlr-runs/dispatchd.log`), `--queue` (queue directory, default
  `~/.ashlr-runs/queue`). With a subcommand, the subcommand's own flags apply.
- **fleet-act**: positional `verb` (required: `pause`, `resume`, `kill`,
  `reassign`, `slots` or `steer`); `--lane`, `--job`, `--slots`, `--message`
  (verb inputs), `--queue`, `--apply`, `--dryRun`, `--json`.
- **fleet-bets** — `--json`, `--queue`, `--router`, `--ready`, `--metrics`,
  `--src`.
- **fleet-collisions** — `--file` (JSON input; omit or `-` for stdin),
  `--json`.
- **fleet-delivery-lag** — `--fixture` (required JSON snapshot), `--json`.
- **fleet-freshness** — `--runs` (default `~/.ashlr-runs`), `--json`.
- **fleet-graph** — `--json`, `--queue`, `--router`.
- **fleet-gc** — `--json`, `--root`, `--runs`, `--queue`, `--reapIdleHours`,
  `--emptyIdleHours`, `--budgetSeconds`, `--ghBin`, `--lsofBin`, `--ghMax`,
  `--dryRun`. Always dry-run; there is no mutating mode.
- **fleet-lag** — `--json`.
- **fleet-lanes** — `--json`, `--queue`.
- **fleet-latency** — `--json`.
- **fleet-match** — `--json`, `--queue`, `--role`, `--capability`, `--tier`,
  `--job`, `--capabilitiesFile`, `--modelsFile`.
- **fleet-reds** — `--json`.
- **fleet-sheet-status** — `--runs`, `--sheet`, `--execution`, `--expect`,
  `--json`.
- **fleet-silent** — `--runs`, `--json`.
- **fleet-slo** — `--json`.
- **fleet-stream** — `--dispatch`, `--jobs`, `--follow`, `--sse`, `--port`.
- **fleet-stuck** — `--json`.
- **fleet-supply** — `--json`, `--queue`, `--log`.
- **fleet-waste** — `--metrics`, `--hours`, `--json`.
- **worktree-disk** — `--repo` (default: current directory), `--base` (merge
  target, default `origin/HEAD` or `main`), `--json`. It reads local files and
  Git state only; it never deletes worktrees or fetches.

`fleet-act` is the only command here that writes, and only with `--apply`:
it appends a request to `fleet-act.audit.jsonl` for a dispatcher consumer and
never interpolates input into a shell. Everything else is read-only. Never put
secrets in `--message` or other argument strings.

`fleet-match` is the additive capability-matrix layer for the resource-agnostic
scheduler: it joins `slots.json` quota, journal running/queued counts,
`capabilities.json` role/capability/tier declarations and `models.json` into one
report, then — given `--role`, `--capability`/`--tier`, or `--job` — lists which
resources are eligible and why the rest are not (`missing-role:<role>`,
`missing-capability:<tag>`, `tier-unsupported:<tier>`, `held`, `fleet-hold`,
`fleet-at-capacity`, `at-capacity`). Matching never branches on a provider or
lane name; undeclared resources serve the `implementer` role on every tier, the
same contract dispatchd applies today. It does not change dispatchd's lane
admission — it reports what a capability-driven scheduler would see. Declare
resources in `capabilities.json` beside the queue directory
(`{ "schema": "fleet.capabilities.v1", "resources": { "<id>": { "roles": [...],
"capabilities": [...], "tiers": [...] } } }`); absent declarations (missing file
or unlisted resource) fall back to the implementer default without incrementing
`sources.capabilitiesDropped`. Invalid per-resource entries inside a valid
`capabilities.json` fall back to the implementer default and increment
`sources.capabilitiesDropped` (a malformed or wrong-schema file sets
`sources.capabilities` to `"invalid"` with `sources.capabilitiesDropped: 0`).

## What the queue readers read

These commands observe the fleet; the dispatcher itself lives outside this
repository. With the default `--queue` (`~/.ashlr-runs/queue`):

- `fleet-lanes` reads `slots.json`, `queue.jsonl` and `jobs.jsonl` and joins
  records by job ID. It checks that `HOLD` exists but never reads it.
- `fleet-graph` reads the same three files; `--router` replaces `queue.jsonl`.
- `fleet-bets` joins the leader ledger `router-queue.md`, `ready.tsv` and
  `~/.ashlr-runs/metrics/jobs.jsonl`.
- `fleet-supply` reads `queue.jsonl` and `slots.json`, plus `dispatchd.log` and
  `restock-author.log` beside the queue directory.

Lane names, targets and tiers are runtime configuration. A missing or
unreadable input can yield unknown values, and an idle reason is a
diagnostic from these files, not proof that a lane can or cannot launch. Do not
create or remove a hold because of a report.

## Worktree disk report

Run `stack worktree-disk` inside a Git repository to rank its registered worktrees by allocated disk bytes.

The merge target defaults to the local `origin/HEAD` reference, falling back to `main`. Merged means the worktree's recorded HEAD is an ancestor of that target, not that a pull request was merged. The target is local and may be stale. Dirty includes tracked changes and untracked files, following Git's ignore rules. Either state is `null` in JSON when it cannot be determined.

Sizes sum filesystem allocated blocks, including ignored files, directory metadata and each worktree's `.git` entry. The main worktree usually includes the shared Git object store; linked worktrees do not. Symlinks are counted but not followed, and hard links are counted for each directory entry. Sizes are estimates, not guaranteed reclaimable space. An incomplete scan is marked with `+` in text and `complete: false` in JSON; its bytes are a lower bound. Missing registered paths are included with an incomplete size and unknown dirty state.

## Worktree GC report

`stack fleet-gc` classifies the job worktrees directly under the worktree root (default `~/Projects/ashlrai/wt`) against fleet state in `~/.ashlr-runs` and each owning repository's `git worktree list`. It is always a dry run. It deletes, moves, fetches and prunes nothing, and there is no delete or quarantine mode. Collection stays with the dispatcher's lock-aware reapers (`dispatchd.py`, `reap-one.sh`, `reap-merged.sh`), whose gates this report mirrors.

Each entry is `preserve`, with every reason found, or `collect-candidate`, with its evidence `basis`. An entry is a candidate only when all of these hold:

- Its name is a valid job id, and `<runs>/<job>.base` records a 40-hex base SHA, a branch and a worktree path that resolves to this entry.
- There is no liveness or claim signal: no `.dispatched`, `.reaping` or lock file, no pid file (live, stale or unreadable), no keep, kept or reaping status, no queued job, and no activity in the last 15 minutes.
- It has one evidence basis:
  - `result-pr`: the last `RESULT` line in `<job>.publish` is a well-formed PR URL.
  - `result-empty`: the last `RESULT` line is `RESULT EMPTY`.
  - `done-noop`: the dispatcher recorded a precheck skip for the job.
  - `empty-inferred`: there is no publish record, and the job log ends with a finished-run marker and has stopped growing.

  Any other last `RESULT` line (archived, denied, abort or unrecognised) preserves as `kept-supervisor:<class>`.
- It is a registered, unlocked, non-prunable linked worktree, and `lsof` shows no process holding it.
- It is not on the hold list or a publish queue. `codex/*` branches always preserve, and so do `claude/*` branches without a PR. A `claude/*` PR must have been published at least 30 minutes ago.
- The tree is clean. For `result-pr`, HEAD must be reachable from a remote-tracking ref. For the other bases, HEAD and the tree must equal the recorded base. For `empty-inferred`, ignored files are allowed only under build directories such as `node_modules`, `dist` and `coverage`.
- It has been idle for at least `--reapIdleHours` (default 2) for `result-pr`, or `--emptyIdleHours` (default 6) otherwise. Idle time is measured from the newest of the run markers and a full walk of the tree.
- For `result-pr`, `gh pr view` reports the PR as `MERGED` or `CLOSED`.

Unknown, unreadable or contradictory evidence preserves the entry. That covers a git or `gh` error or timeout, a missing `lsof`, an incomplete tree walk, an unreadable hold list, and running out of `--budgetSeconds` or `--ghMax`. The JSON report (`schemaVersion: 1`, `mode: "dry-run"`) gives counts by class, basis, reason and `RESULT` class, the status of every `sources` file it read, `scan.complete`, and registered worktrees whose directories are missing (`staleRegistrations`). A candidate is not an instruction to delete anything, because the reapers re-check every gate under their own locks.

## Repo hygiene report

`scripts/repo-hygiene.ts` audits every Git checkout directly under a root directory. Run it from a Stack checkout:

```sh
bun scripts/repo-hygiene.ts --root ~/Projects/ashlrai
bun scripts/repo-hygiene.ts --root ~/Projects/ashlrai --repos ashlr-stack --md /tmp/fleet-repo-hygiene.md
```

It always prints a `schemaVersion 1` JSON report to stdout. `--md <file>` also writes a Markdown summary: a fleet table, then one section per repository. `--repos a,b` keeps checkouts whose directory name contains one of the names. Without `--root` it uses the directory that holds the main checkout.

A checkout is inspected only when `gh api repos/ashlrai/<directory name>` reports it as public. Without a signed-in `gh`, or for any other checkout, it is left out and `repos` can be empty.

The report covers linked worktrees (prunable and detached), code line counts, declared and outdated dependencies, dead-export and unused-import candidates, test files and skipped tests, broken relative Markdown links, missing script references and basic CI workflow flags. It runs `bun outdated`, `npm outdated --json` and `cargo update --dry-run`, installs nothing and writes nothing inside the audited checkouts. The candidates are heuristics. Check each one before deleting files, changing dependencies or pruning worktrees.

## Outcome trends report

Run from a Stack checkout with Bun (`scripts/fleet-metrics.ts`):

```sh
bun scripts/fleet-metrics.ts 2026-01-01T00:00:00Z 2026-01-08T00:00:00Z
# Optional third argument: path to a different jobs.jsonl
```

The read-only JSON report groups event counts by lane and repo, using `unknown` when a name is missing or invalid. Both window endpoints are inclusive. `finish` and `reap` events count as reaps. Counts are events, so repeated events count repeatedly. Compare equal-length windows to see trends.

Merge yield is the number of distinct PR URLs published by a group in the window that have a `MERGED` outcome by the window end, divided by distinct PR URLs published by that group in the window. It is null with no PRs. Outcomes are joined by URL regardless of file order; outcomes after the window are excluded. Open PRs remain in the denominator, so recent cohorts can have an understated yield. A URL published in multiple groups contributes to each group. Rows without a PR URL do not enter the denominator.

Each group's `checks` counts use the same published PRs as merge yield. Each PR counts once as `pending`, `skipped`, `failed`, `success`, or `unknown`, based on its newest outcome by the window end. For equal timestamps, the last row wins. Older `red` and `green` values count as `failed` and `success`. A legacy `checks_red: true` also counts as `failed` when `checks` is absent or null. A legacy `false` alone, an unrecognized check value, or a missing outcome counts as `unknown`.

Failure signatures are fixed categories: precheck skips, empty finishes/reaps, empty publishes, and publish errors. They count events and can overlap across a job; they do not expose error text, codes, job IDs, or URLs. Lane and repo are input metadata and should themselves contain no secrets. Unrecognized events are ignored; recognized events with invalid timestamps are counted separately. The report requires explicit ISO timestamps with a timezone and a complete, valid JSONL regular file of at most 32 MiB; missing, malformed, oversized, or symlink sources fail rather than presenting partial results as complete.

## Job run records

`fleet-sheet-status` reads a JSONL table of `fleet.job-run.v1` records that
Stacksync writes — one record per execution, with per-stage timings, row
counts and the last error. `JOB_RUN_SCHEMA` in
`packages/core/src/fleet/sheet-status.ts` is the schema tag every record
carries. This repo only reads the table; nothing here writes records.

## Fleet freshness

Run `stack fleet-freshness` for a plain-language status view or add `--json`
for the typed, schemaVersion 1 report. It reads the guardian heading in
`supervisor/status-main-guardian.md` in the local host's time zone, job-scoped
events in the last 32 MiB of `metrics/jobs.jsonl`, and waiting jobs from
`queue/ready.tsv` with lane names from `queue/slots.json`.
Guardian and job event ages over 30 minutes are stale. For each lane, the
oldest waiting job's observed enqueue age is stale after six hours.
Parked jobs are excluded. Missing enqueue evidence, including a launch
since the last enqueue, produces an unknown age. If any queued job's age
is unknown, the lane's oldest age is unknown too. A known empty lane
has `queued: 0` and `oldest: null`. Unreadable queue data has `queued: null`.
The report includes source read status and never substitutes file modification times.

For authoring and reviewing fleet jobs, see [Fleet job prompts](fleet-job-prompts.md).
