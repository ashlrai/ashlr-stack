# Fleet repo hygiene

Use `bun scripts/repo-hygiene.ts --md <file>` from a Stack checkout to write a read-only fleet hygiene report. The command does not install dependencies, edit repositories, or delete worktrees.

For the fleet command surface, see [fleet commands](fleet-commands.md). For the docs index, see [docs/README.md](README.md). The report generator lives at [scripts/repo-hygiene.ts](../scripts/repo-hygiene.ts), and the fleet checkout list it compares against is [packages/cli/src/lib/doctor-repos.ts](../packages/cli/src/lib/doctor-repos.ts).

## What the report checks

The report summarizes repository state that is useful when deciding where to spend cleanup time:

- linked worktree counts, including prunable and detached entries
- rough code line counts
- declared and outdated dependencies
- dead-export and unused-import signals
- test-file counts and skipped-test signals
- broken relative Markdown links and missing script references
- basic CI workflow flags

The report is a heuristic audit, not an automatic cleanup step. Verify any candidate before deleting files, changing dependencies, or pruning worktrees.

## Run it

```sh
bun scripts/repo-hygiene.ts --root ~/Projects/ashlrai --json
bun scripts/repo-hygiene.ts --root ~/Projects/ashlrai --md /tmp/fleet-repo-hygiene.md
```

`--json` prints the schema-versioned report to stdout. `--md` writes a Markdown summary to the path you give it.

## Read the output

The Markdown report starts with a fleet table, then one section per repository. The per-repo section points out examples of outdated dependencies, dead-export candidates, broken doc links, and missing package scripts so you can inspect the exact files before acting.

For the Markdown renderer, inspect [the report section in `scripts/repo-hygiene.ts`](../scripts/repo-hygiene.ts#report-rendering). For the fleet worktree retention rules that should guide manual cleanup, read [the safe fleet worktree GC proposal](worktree-gc-proposal.md).
