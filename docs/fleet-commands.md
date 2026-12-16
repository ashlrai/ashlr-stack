# Fleet commands

For the machinery and its verification limits, see the [fleet architecture map](fleet-architecture.md).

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
| `worktree-disk` | Rank a repository's registered Git worktrees by allocated disk bytes, with merged and dirty state. See [Worktree disk report](worktree-disk.md). |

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

The source core package exports `runJobStages`, `appendJobRunRecord`,
`JOB_RUN_SCHEMA`, and `SYNC_STAGES` from `packages/core/src/fleet/job-run.ts`.
This is a library API, not a CLI command or an automatic integration with a
running Stacksync deployment. Check the installed package version before using it.

`runJobStages` runs supplied stages in order. Each stage receives mutable
`rowsIn` and `rowsOut` counters. A thrown error stops execution, preserves that
stage's partial counts, and marks later stages skipped. The returned
`fleet.job-run.v1` record includes stage timings, overall counts, status, and
the last error. Callers must check `record.status`; stage failures are returned
in the record rather than thrown. Invalid or negative counts become zero.

By default the runner writes one JSON line to stdout. Set `logLine: false` to
silence it, or provide a sink. `tablePath` also appends a JSONL record, creating
parent directories as needed. If that append fails, the returned and logged
record carries `persistError`; there is no persisted record for that attempt.
Errors are flattened and length-limited, but are not redacted. Do not include
secrets or row payloads in error messages or other caller-supplied fields.
A throwing log sink can still reject the call.

`SYNC_STAGES` names the conventional Stacksync stages; callers supply the actual
stage functions. Records describe only runs that use this API.

For authoring and reviewing fleet jobs, see [Fleet job prompts](fleet-job-prompts.md).
