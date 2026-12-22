# Changelog

## Unreleased

### Since v0.3.16

**Added**

- `stack fleet-freshness` reports guardian status age, last job event age and oldest queued work by lane, with explicit unknowns in text and JSON.

**Changed**

- `stack doctor` runs its service healthchecks together instead of one after another, so it takes as long as the slowest service (8 services at 120 ms each: ~980 ms to ~120 ms). Results still print in config order.
- Reading the Phantom vault (`stack env show|diff`, `stack info` and the matching MCP tools) now spawns `phantom list --json` alone. Stack runs the `phantom --version` install probe only when the list fails, so a missing Phantom is still reported as missing. That is one spawn instead of two, about 11 ms less per read on macOS.
- The MCP tools `stack_env_show` and `stack_env_diff` now render their default text in-process (as `stack_deps` and `stack_projects_list` do) instead of spawning the CLI, saving a Node boot per call. A missing Phantom or unreadable project still runs the CLI so its error text is unchanged.
- A `.stack.toml` or `.stack.local.toml` field with the wrong type is now an error that names the key and the spelling Stack expects, for example ``.stack.toml: `services.supabase.secrets` must be a list of secret names, but it is a string. Write it as `secrets = ["NAME_ONE", "NAME_TWO"]`, then retry.`` Stack used to read such a field (`secrets = "X"`, `resource_id = 123`, `services = "x"`, an `[[environments]]` entry with no `name`) as absent, so the service showed no secrets and the next write dropped the value from the file. The message never echoes the value. Unknown keys are still ignored.
- `stack env show --env <name>` now rejects a name `.stack.toml` does not declare, and says how to add it, instead of printing a report for it. A raw `open` failure reads "Cannot access <path>" rather than assuming a write. `stack doctor --fix --json` says on stderr that nothing was remediated, and `doctor --fix` re-runs setup under the service's provider name.
- `stack_info` with `json: true` now runs inside the MCP server instead of spawning the CLI: about 150–200 ms down to under 20 ms per call. It shares `buildInfoJson` with `stack info --json`.
- Every `--json` failure from `info`, `remove`, `deps`, `providers`, `ci`, `upgrade`, `onboard`, unknown flags and unknown commands now carries `"schema": "ashlr.stack.error/v1"` next to `error`, so an agent can tell a failure from a report by `schema` alone. `fleet-match` flag errors and a malformed Turso `--use` id now name the exact command to run.
- The MCP server answers non-JSON `stack_list` and `stack_status` in-process (the same text the CLI prints) instead of spawning `stack`: about 225 ms and 390 ms per call down to about 15 ms. A failed config read still spawns the CLI for its error output.
- The MCP server answers `stack_providers` and `stack_templates_list` without `json: true` in-process too, with the same text `stack providers` and `stack templates list` print. That is the form a client sends when it passes no arguments, and each call used to boot a `stack` CLI process: about 135 ms per call down to under 1 ms (about 3 ms for the first). An unknown `category` still spawns the CLI for its error output.
- The MCP server answers `stack_deps` and `stack_projects_list` without `json: true` in-process as well, with the same text `stack deps` and `stack projects list` print: about 180 ms per call down to under 1 ms. A failed config read still spawns the CLI for its error output. `stack_deps` with `json: true` outside a project now returns the same `ashlr.stack.error/v1` payload as `stack deps --json`; it used to omit `schema`.
- `stack_env_show` and `stack_env_diff` with `json: true` run inside the MCP server, so each call skips a ~170 ms CLI boot. The CLI and the server build the same payload from one function in core.
- `stack_status` with `json: true` runs inside the MCP server like the env tools, about 190 ms faster per call (measured 1 ms against a spawned `stack status --json`, Phantom absent). The status report and its probes moved from the CLI to `@ashlr/stack-core/status`; the CLI output is unchanged.
- The Stack site shares the Ashlr and Phantom obsidian palette, serves its fonts and provider logos locally, and links to the ecosystem from every page.
- "Phantom is not installed" names the install command for your platform: `brew install ashlrai/phantom/phantom` on macOS, `curl -fsSL https://phm.dev/install.sh | bash` on Linux, and the release download page on Windows. Every message used to say `brew`, including on machines without Homebrew. The same holds for the "upgrade Phantom" fixes and for `next_step` in `stack doctor --json` and `stack status --json` (`command` is `null` on Windows). `stack exec`, `stack import`, `stack env --json` and the other `--json` commands now print one shared sentence.
- A project without a Phantom vault says so once, with one command: `This project has no Phantom vault yet ... Run \`phantom init --empty\` in your own terminal, then retry.` The message used to give that command twice. A failed `stack add` ends with `stack add <the provider's name>` instead of the literal `stack add <provider>`, and `stack sync` without `--platform` shows `Usage: \`stack sync --platform <platform>\``.
- An unknown option nothing is close to now lists what the command accepts (`Unknown option --yes for `stack remove`. It accepts --env, --json.`). "Did you mean" also accepts an unambiguous prefix of three or more letters, so `stack add ver` suggests `vercel`.
- A stray positional now says where the value goes: `stack scan ./app` suggests `stack scan --path ./app`, and likewise for `--from`, `--dir`, `--file` and `--platform`. A bare group (`stack env`, `stack templates`) lists its subcommands on the error line. "Did you mean" suggestions allow one edit per three letters of a short name, so `mcp` no longer suggests `ci`. `stack providers --category` with a mistyped category suggests the nearest one. A failed `npm` step in `stack upgrade` names the exact `npm` command to run to see its error.
- `stack import --from /abs/path/.env` reads that absolute path instead of looking for it under the current directory. `stack scan --path` says whether the path is missing or is a file and how to fix each; `stack swap`, `stack clone`, `stack deps` and `stack scan --confidence` failures name the command to run next. The MCP servers answer an unknown tool name with the near miss (`stack_lsit` -> `stack_list`), and every `cwd` refusal says what to pass instead. "Did you mean" suggestions treat two swapped letters as one typo.
- The MCP server's resource errors (`stack://current/...`) name the valid URIs, the allowed files, or the command that creates a missing file (`stack init`, `stack add <provider>`) instead of "Unknown resource uri" / "does not exist in cwd".
- A provider API refusal says what was refused, the HTTP status and the fix for that status, in one shape for Supabase, Neon, Turso, Vercel and Sentry: a 401 says the stored credential expired and to run `stack login <provider>`, a 403 that it lacks scope, a 402 that the account hit a plan limit, a 429 to wait a minute, and a 5xx that the provider is failing (and, on a create, to check its dashboard before retrying). The provider's own reason is one line of at most 200 characters instead of the raw response body. `stack add` for a service already in the stack gives the `stack info`, `stack add <provider> --use <id>` and `stack remove` commands with the provider's name. An empty key or token prompt, a Cloudflare or Turso token that sees no account, and a browser sign-in whose callback server cannot start or returns no code each say what happened.
- `stack doctor` no longer sends you round a loop. When `--fix` cannot repair what failed (it already ran, `.stack.toml` is unreadable, or the service has no resource id on this machine, as after a fresh clone), the next step is "Apply the fix named on each failed check", not `stack doctor --fix` again, and `--fix` says to attach the resource with `stack add <provider> --use <id>` instead of "already in this stack". Health details name the fix: a missing resource id gives the `--use` command, a 401/403/5xx gives the fix for that status, a missing project says it was deleted or belongs to another account, and a credential that did not verify says the provider rejected it or was unreachable, with the `phantom remove` and `stack login` commands. Neon no longer reports a rejected key as "project not found". An unreadable config counts as "the project config could not be read", not "1 of 1 service failed".
- A `~/.stack/projects.json` of the wrong shape (a hand edit, or entries missing fields) reads as its usable entries instead of failing `stack projects list` with "this looks like a Stack bug". The MCP server reports an unreadable `stack://current/...` file with the path, the reason and the fix instead of `EISDIR: illegal operation on a directory, read`.
- A missing required argument now ends with the exact usage (`Usage: stack clone <URL> [DIR]`), and verbs from other CLIs (`stack logout`, `rotate`, `install`, `rm`, `ls`, ...) suggest the Stack command that does the job.
- `ashlr-stack-mcp` starts faster: its bundle no longer ships Ajv, which the MCP SDK built on every start only to validate form elicitation, a feature the server never uses. `dist/server.js` goes from 717 KB to 481 KB, and time to answer `initialize` drops by about 15%.
- `ashlr-stack-mcp` and `@ashlr/stack` bundle each module once. A `#!/usr/bin/env bun` line on the source entries made Bun emit a second copy of every module the entry imports, including a second set of the MCP SDK's protocol schemas that the server built on every start. `dist/server.js` goes from 532 KB to 505 KB and each server start uses 6 to 8 ms less CPU, and `dist/index.js` from 831 KB to 779 KB.
- `ashlr-stack-mcp` starts faster: its build now splits, so the in-process catalog tools' `@ashlr/stack-core` modules (reports, scan, config and all 45 provider adapters) load on the first catalog call instead of with every server start. Startup now loads 337 KB of JavaScript instead of 549 KB, and `initialize` + `tools/list` uses 3 to 10 ms less CPU per server start; the first `stack_providers` or `stack_scan` call is 5 to 10 ms cheaper too, because it no longer loads the provider adapters. The `stack` CLI is located on the first spawned tool call rather than at startup.
- `stack` and `ashlr-stack-mcp` load fewer Node internals at startup. Under Node, importing `node:fs`, `node:util` or `node:process` as ESM also loads every lazily defined export, such as `fs.promises`, readline, the REPL history module and `worker_threads`. Both builds now load those three through `require()`, and the MCP server imports `child_process` and the JSON file helpers only when a tool call needs them. `stack --help` loads 28 extra Node modules instead of 51 and runs 1 to 2 ms faster. The MCP server loads 27 instead of 46 and answers `tools/list` about 5 ms sooner.
- `npx @ashlr/stack` starts faster: the CLI build now passes `--splitting`, so the lazy command and provider imports in `src/index.ts` stay lazy in `dist/`. Every run used to parse the single ~800 KB bundle; `stack --version` now loads ~17 KB of entry chunks and `stack providers --json` ~180 KB, cutting the JavaScript-compile share of a cold run roughly in half on the npm Node path.
- Commands that never provision load less code. CLI sources import `@ashlr/stack-core/<module>` instead of the package root, which pulled the provisioning pipeline, recipes, the TOML parser and the Phantom client into every command that used one helper. `stack fleet-waste` and `stack fleet-lanes` load about 80 KB of JavaScript instead of 300 KB, `stack completion` 137 KB instead of 302 KB and `stack env` 261 KB instead of 365 KB. A run of those commands is 10 to 19 ms shorter (about 15 to 25%) on Node. `@ashlr/stack-core` exports every module under `src/` by path.
- More failures say what happened and the command to run. `stack add`, `stack exec`, `stack swap` and `stack projects register` outside a project name the path where `.stack.toml` was expected. `stack add <unknown>` names the provider and an example command instead of "Pick one from the catalog above." A mistyped template in `stack init --template` or `stack templates apply` gets a "Did you mean" suggestion. A failed `stack init --template` ends with the retry command. `stack init` over an existing file, `stack remove` with no service, `stack sync` with an unsupported or missing platform, `stack completion` with an unsupported shell, `stack exec` with no command and `stack import` with a bad line each show a working command. `stack env show --json` and `stack env diff --json` without Phantom give the install command, and `stack worktree-disk` outside a repository passes on git's reason and names `--repo`.
- More errors say what happened and the command to run. A malformed `.stack.toml`, `.stack.local.toml` or recipe names the file and line (`CONFIG_INVALID`) instead of a bare "Invalid TOML document" and code frame. A network failure names the host and says to check the connection, proxy or VPN (`NETWORK_UNREACHABLE`); a failed create request also warns that it may have reached the provider. A mistyped provider in `stack login`, `stack swap` and `stack info`, or a mistyped service name, gets a "Did you mean" suggestion within two edits. An agent's `stack add`/`stack login` without a terminal names one command, not two. A refused credential write says how to find and clear the existing name. `stack upgrade` health-check failures name both versions and the reinstall command, and a failed `stack doctor` counts the failed services. Stack traces stay behind `--debug`.
- A mistyped command (`stack statu`) now suggests the nearest one and says to run `stack --help`; `stack apply <missing-recipe>` no longer runs its path into the next sentence. `stack apply` with no saved recipes gives the `stack recommend "<what you are building>" --save` command, without a terminal it names the recipe to pass, and a failed apply ends with the retry command.
- `stack info <service>` with an unknown service now names the configured services (and a case-mismatch suggestion), the same as `stack remove` and `stack open`.
- `stack ci init` gives its one refusal everywhere. Without a `.stack.toml` it used to say to run `stack init` first, and next to an existing `stack-ci.yml` it said the file already exists; both led back to the same refusal.
- Common failures now say what happened and the exact command to run next: `stack clone` (bad URL, existing directory, git missing or failing), `stack recommend` with no query, `stack remove --all-orphans` outside a project, `stack import` with a missing file, `stack add --use ""`, `stack env export --example` over an existing file, `stack env diff` with missing secrets, a failed `stack templates apply` (names the failed services), a failed `stack swap` provision, and `stack upgrade` registry errors. A global `--debug` flag prints the stack trace for a failed command, like `STACK_DEBUG=1`; arguments after `--` or `exec` pass through.
- The macOS and Windows jobs (typecheck plus affected tests, install smoke) run only on pushes to `main`, the daily schedule and manual dispatch, so they cannot hold the merge queue. `Gate (windows)` and `Gate (macos)` accept those skips on pull requests (#1662).
- Auto-revert acts only on a commit whose own push run turned `main` red and whose first parent has a green push CI Gate run. Otherwise it skips, and when a commit in the suspect range has no completed push run it opens one issue per window naming the last green SHA. At most one `revert/` pull request is open at a time (#1663).
- The read-only command lists in `AGENTS.md`, `llms.txt`, `docs/examples.md` and the site's docs and AI-agent pages match the README's three `npx` commands. They no longer suggest `stack templates list --json`, which reports no templates on the published 0.3.16. The docs index lists every doc, and a redundant stub that only linked to another doc is gone.
- The secret-shape scan reads binary-flagged diffs with `git diff --text` (#1665).
- GitHub Actions dependencies bumped (3 updates) (#1664).
- Contributor readiness: `CONTRIBUTING.md` is shorter, with one setup command (`node scripts/setup.mjs`) on every OS, and the README quickstart is three read-only `npx` commands. The pull request template is shorter and no longer has an "Agent used" line, and the bug report and provider request forms ask for placeholders instead of credential values (#1673).
- The daily and manual full-suite CI jobs dropped unused per-step draft and docs-only conditions (#1673).
- The provider counts in the `@ashlr/stack-core` and site package READMEs are generated blocks now, so `bun run fresh:check` fails when the registry grows and they are not updated.
- Faster npm `stack`: the `bin/stack.mjs` launcher runs `dist/index.js` in its own process instead of starting a second Node runtime, about 200 ms (~45%) less per call for `npx` and every MCP tool call. The OAuth callback server loads `node:http` only when a sign-in needs it, so other commands no longer load Node's HTTP client at startup.
- `stack providers --json` and the MCP `stack_providers` tool answer from the static catalog instead of loading every provider adapter module — 45 fewer module initializations on the path (about 10 ms less CPU per call). A bare `stack --version` and `--ashlr-handshake` now answer before the dispatcher and update-check modules load, and off a TTY the update-check module is never loaded.
- `stack <command>` starts the command module's fetch while the dispatcher modules are still loading instead of after them, so a dispatched run overlaps ~10-25 ms of serial module loading on the Bun paths (release binaries and `bun run`); the npm Node path is unchanged.
- The interactive update check no longer holds a finished command open: it is abandoned 300 ms after the command ends (it could delay exit up to 1.5 s on a slow or blocked network), and a failed check is retried after an hour instead of on every command.
- Removed the deprecated `ensureInitialized` alias of `assertProjectInitialized` from `@ashlr/stack-core`; no shipped caller used it. Unused `materialize` context parameters now carry the `_ctx` convention, and stale imports and test-helper surface are trimmed.
- More errors say the fix. A `phantom` call that times out (`PHANTOM_TIMEOUT`) names the verb that hung and says to run it in a terminal and upgrade Phantom Secrets. `stack exec --as` refused for a missing or unreadable Locus names `stack doctor --ecosystem --install locus`. `stack fleet-act`, `fleet-stream`, `fleet-waste` and `fleet-match` argument errors show the accepted form and a working example. The MCP server names the binary and the fix when `stack` is on disk but cannot start (permissions, not just PATH), and a dead `local-lane` upstream names the command and says to check it is installed.
- Removed from `@ashlr/stack-core`: the unused `runJobStages`, `appendJobRunRecord` and stage-retry helpers (`fleet/job-run.ts`, `fleet/stage-retry.ts`) and the never-called `promptFirstRun` telemetry prompt. `fleet-sheet-status` still reads `fleet.job-run.v1` tables, and telemetry stays off until `stack telemetry enable`. `docs/fleet-commands.md` and `docs/PRIVACY.md` no longer describe the removed APIs.
- Network errors name more causes: a certificate-verification failure (proxy, VPN or antivirus intercepting HTTPS, with the `NODE_EXTRA_CA_CERTS` fix), a fetch timeout, a connection lost mid-request, and more errno codes (`ENETDOWN`, `EHOSTDOWN`, `ECONNABORTED`, `EAI_*`, `EPROTO`), including the real cause inside Node's `fetch failed` and `AggregateError`. A missing module names the reinstall command. `stack fleet-collisions` names the `gh pr list` command that produces its input, and the `fleet-sheet-status --execution` and `--expect` errors, `stack onboard --client` and `stack exec --as` usage errors show a working example.
- More failures say why and what to run. The fleet reports that read GitHub (`stack fleet`, `fleet-lag`, `fleet-latency`, `fleet-slo`, `fleet-stuck`, `fleet-reds`) and `stack doctor --repos` used to print "unavailable" or "unknown" for every repository with no reason; when no repository has data they now say on stderr whether `locus` or `gh` is missing from PATH or the call failed, with the command to run (`stack doctor --ecosystem --install --apply locus`, `gh auth login`, `gh auth status`). `stack fleet-delivery-lag` says whether the `--fixture` file is missing, is not JSON, or has the wrong shape, and shows the expected shape. `stack info` and `stack open` on a service whose `provider` is unknown name the `[services.<name>]` entry to fix instead of "No provider registered". `stack doctor --ecosystem --install <unknown>` suggests the nearest tool and a full command. A permission error on a write under a directory that does not exist yet names the existing directory to make writable.

**Documentation**

- The three scan pages are one [scan guide](docs/scan-guide.md) (inputs, JSON output, errors and recovery). `docs/scan-output-examples.md` and `docs/scan-troubleshooting.md` are gone, and the docs index and `STACK.md` link the guide. A test runs the guide's commands against the CLI.
- Docs point published claims at 0.3.16 (#1661).
- The site deploy notes describe the one path in use. `packages/site/DEPLOY.md` is folded into `packages/site/README.md`, and the unused Cloudflare Pages files (`wrangler.toml`, `public/_headers`, `public/_redirects`) and the commented-out Cloudflare job in `deploy-site.yml` are removed. The `/install`, `/cli`, `/mcp`, `/providers` and `/templates` aliases in `_redirects` never worked on the Vercel-hosted site.
- Agent instruction files no longer ask for the removed "Agent used" pull request line.
- The Phantom wiring docs are one [Phantom wiring page](docs/phantom-wiring-status.md), replacing six overlapping pages. It now says that webhook secrets such as `STRIPE_WEBHOOK_SECRET` are not part of the vault check, and it links source files instead of line numbers.
- Corrected the supported versions in `SECURITY.md`, the release workflow description in `docs/RELEASE.md`, the demo script and stale version references.
- README FAQ answers match the three-command quickstart, `docs/getting-started-ecosystem.md` no longer records stale Phantom and Locus versions, and the `AGENTS.md` link in `.github/copilot-instructions.md` resolves.
- The docs-freshness test accepts the `stack statu` citations in `docs/site-changelog-review.md` and `docs/site-apply-change-reference.md` as deliberate quotes of the mistyped-command entry, asserting they still reject as an unknown command. `tests/leader-fleet-context` no longer imports the removed `isFleetRow`; it uses `isRecord` like the other fleet readers.
- [Fleet commands](docs/fleet-commands.md) now holds the worktree disk report, the repo hygiene report and the list of files each queue reader opens. The hygiene section says what the script does: it always prints JSON, `--md` adds a Markdown file, and a checkout is skipped unless `gh` reports it as public. Removed `docs/fleet-architecture.md`, `docs/AUTONOMOUS-RECOVERY.md` and `docs/leader-fleet-context-proposal.md`, which described Phantom and host machinery that this repository does not contain and could not verify.
- `CONTRIBUTING.md` points `runPkceFlow` at `packages/core/src/oauth.ts`; a bare `oauth.ts` alongside the `providers/` files implied a module that does not exist. The docs-freshness test now also checks `stack` examples in `AGENTS.md`, the other agent briefs, `SUPPORT.md`, `SECURITY.md`, the plugin README and slash-command docs, the telemetry-worker and site READMEs, and the site maintainer notes.

**Fixed**

- `stack doctor --fix` re-wires each service against its own resource when two services share a provider. It used to write the second service's resource id over the first service's entry.
- A service named differently from its provider (`[services.db]` with `provider = "supabase"`) is now found by its provider name. `stack swap supabase neon` swaps it; it used to answer "supabase is not in this stack", the very command `stack swap db neon` told you to run. `stack add supabase --use <id>`, the fix `stack doctor` and `stack info` name after a fresh clone, attaches the resource to `db` instead of adding a second `supabase` service beside it, and `stack templates apply`, `stack scan --auto` and `stack import` skip the provider as already in the stack.
- Error messages name the next command: `stack list` (and every command that needs `.stack.toml`) run from a project subdirectory names the directory to `cd` to instead of suggesting `stack init`; `stack exec` credits a failure to the wrapped command instead of "phantom exec exited N", and exit 127 or 126 says the command was not found or is not executable; `stack add`, `stack login` and `stack swap` typos suggest the full corrected command (`stack add vercel`), and `stack add` no longer prints the whole provider catalog above a near match; an unreadable `phantom list --json` no longer repeats the upgrade advice.
- `stack doctor` checks a service against the provider its entry names, so `[services.web]` with `provider = "vercel"` is no longer reported as `No provider registered for "web"`.
- `stack doctor --reconcile` and `stack sync` find a renamed service by its provider: a `[services.db]` with `provider = "supabase"` was reported as an orphan `db` plus an untracked `supabase`, and `stack sync --platform vercel` said there was no vercel project when the service was named `web`.
- `stack doctor` and `stack remove` report an unreadable or malformed `.stack.toml` instead of treating it as missing: `stack doctor` no longer prints "No drift" or "(no .stack.toml)" for it, and `stack remove` no longer suggests `stack init` over an existing file. `stack import` explains that `export KEY=value` lines must drop the `export` prefix.
- The Claude Code plugin's session-start notice counts each `[services.<name>]` once, so a `.stack.toml` with `[services.<name>.meta]` sub-tables no longer overcounts, and it says nothing when the file lists no services. The release step that stamps the OAuth client IDs into `@ashlr/stack-core` fails instead of publishing without one when a slot is missing. Behaviour tests cover both scripts and the key check of 16 API-key providers (`stack add railway`, `stripe`, `upstash`, ...).
- `stack onboard --client gemini,gemini --apply` no longer loses your original config: a repeated client name wrote the file twice under one backup name, so the second backup overwrote the original and `--undo` restored the already-wired file. Repeated names are now planned once.
- `stack login constructor` (or `toString`, `__proto__`) says no such provider instead of crashing with "provider.login is not a function".
- A failed `stack sync` ends its sentence before the `stack doctor` hint instead of printing `failed (exit 3):` with nothing after the colon.
- CLI options such as `init --no-provision` and `apply --no-wire` now honor their kebab-case spelling. A wrapped command receives its own flags, and `--debug` preserves JSON output.
- `onboard --undo` validates the entire manifest before restoring files. Failed reattachments and rollbacks now give recovery advice specific to the resources and credentials involved.
- Provider network errors, device sign-in failures and local model errors omit raw transport or response text from the affected diagnostics.
- Fleet outcome trends count pending, skipped, failed, successful, and unknown PR checks. Missing check evidence stays unknown.
- `stack open <service>` opens the dashboard of the provider the service entry names, so a service such as `[services.web]` with `provider = "vercel"` no longer fails with "No provider registered". `stack deps` names services whose provider is unknown instead of counting them in the footer and leaving them out of the graph, and no longer crashes on a service declared without `secrets`. `stack clone` picks the directory git would for `repo.git/` and `git@host:repo.git` URLs.
- Starter templates ship inside the CLI. The npm package and the standalone binaries had no `templates/` directory, so on 0.3.16 `stack templates list --json` reports `"total": 0` and `stack init --template <name>` rejects every name. The templates are now embedded at build time (`packages/core/src/templates.generated.ts`, from `node scripts/gen-bundled-templates.mjs`). Stack also no longer treats a `templates/` folder in the working directory as its template source; `STACK_TEMPLATES_DIR` still overrides the embedded set.
- `stack init --template <name>` provisions the template's services. It listed them in `.stack.toml` before running `stack add`, so every one was rejected as already in the stack. `--noProvision` and `--dryRun` still write the template shape.
- OAuth sign-in (Supabase) fails with `OAUTH_TOKEN_EXCHANGE_FAILED` when the token endpoint returns 2xx without an `access_token`, instead of reporting a rejected token.
- `stack add sentry`: a refused organization or project listing reports `SENTRY_API_ERROR` with the HTTP status instead of "no organizations" or "no projects", and `--use` must be exactly `org-slug/project-slug`.
- `stack add vercel --use` and the Vercel healthcheck report a revoked token as its HTTP status instead of "project not found", and the project id is URL-encoded.
- `stack upgrade` skips a non-executable `npm` or `node` earlier on `PATH` and runs the real one, as a shell does, instead of failing with a permission error.
- Opt-in telemetry events report the running CLI version instead of a fixed `0.2.0`.
- The inference cost summary no longer drops a backend named `__proto__` or `constructor`; recording usage for one wrote `NaN` fields onto `Object.prototype` instead of aggregating them.

**Testing**

- The MCP registry gate test writes its TAP report to a file, so a failure on Windows shows the failing cases, and one platform-specific assertion that did not hold there was removed (#1666, #1668).
- Docs freshness tests that spawn the CLI have longer timeouts for Windows runners (#1674).
- Added checks for the Phantom wire stub reminder staying commented (#1675), nonempty apply changelog glossary explanations (#1676) and the order of the superseded 0.1.0 entry (#1677).
- Behaviour tests for the OAuth PKCE flow and the Sentry and Vercel providers.
- Behaviour contracts for the telemetry ingest worker (`POST /v1/events` shape, CORS and the size cap), the inference `CostTracker` summary, and the `stack recommend --json` output builders shared by the CLI, MCP and the site.
- The apply placeholder history test checks the history and current behavior sections of `docs/apply-placeholder-history.md` independently: the retired placeholder command must stay in the history section and must not appear in the current behavior description.
- The recorded public version in the README, release guide, ecosystem guide, examples, `llms.txt` files, MCP and OpenAPI catalogs and the site's install snippets is 0.3.21, re-verified against the npm registry (all three packages declare Node.js 20 or newer) and the v0.3.21 release assets (five binaries with checksum sidecars).

### Included in v0.3.14 (detailed notes)

These notes were listed here before the `v0.3.14` tag and ship in [0.3.14](#0314-2026-12-14). They remain for existing documentation links and are not new changes for the next release.

**Added**

- A failing CI Gate on a push to `main` opens a revert pull request that merges only through the normal merge queue. Re-land that change as a fix pull request.

**Fixed**

- On Windows, `stack doctor --ecosystem` reports a command as missing when it is not on PATH. Starting every probe through `cmd.exe` turned "not recognized" into an exit code, so a missing tool looked installed. A `.cmd` probe is quoted for `cmd.exe`, including names that contain `&`.
- Linux install smoke follows the same path gate as the job. A closed gate skips that job, and the Linux OS gate accepts the skip.
- A fleet-act audit file that is a symlink is refused before the append. `O_NOFOLLOW` does not apply on Windows, and following the link wrote through it.
- Worktree disk totals use the file size when the filesystem does not report allocated blocks. Windows `stat` leaves `blocks` empty, so the total was not a number.
- An extensionless Phantom script on Windows runs through Git bash, and exit statuses 130, 137, and 143 are reported as signals. A killed `phantom add` was exiting 0 through `cmd.exe` and was treated as success.
- `STACK_BIN` set to a `.js`, `.mjs`, `.cjs`, or `.ts` file runs with the current runtime. Windows cannot start a shebang script, so the MCP server was reporting that the CLI was missing.
- Doc links in `llms.txt` use forward slashes. A Windows build kept backslashes from the directory walk, so `/docs/quickstart` did not match.
- `stack scan` resolves a relative `--path` before reading it. A directory name with leading or trailing spaces can be scanned on Windows.
- The Windows and macOS CI path gate includes `fleet-gc`, so a change to its process spawn runs those legs.
- `fleet-gc` on Windows starts a script stand-in. A shebang runs through Git bash when that binary is installed, and a `.cjs` file runs with the current runtime. A merged RESULT PR stays a collect-candidate. lsof path checks accept Windows separators.

### Included in v0.3.13 (detailed notes)

These notes were listed here before the `v0.3.13` tag and ship in [0.3.13](#0313-2026-12-14). They remain for existing documentation links and are not new changes for the next release.

**Fixed**

- Git fixtures and `fleet-gc` point `GIT_CONFIG_GLOBAL` at an empty file. Git for Windows rejects the NUL device during `git init`.
- The published-release install smoke reads the latest release asset list before downloading. It skips only for `stack-windows-x64.exe` when every Linux and macOS binary and checksum from that mapping is already published, so the first Windows release is not blocked by its own missing asset. An empty list, a renamed or case-mismatched name, a missing Linux or Darwin asset, or any other platform whose own asset is absent still refuses to run the binary.

- Windows CI on a pull request and in the merge queue runs only the tests the diff affects, and that job succeeds without installing dependencies when none are affected. A push to `main`, the daily run, and a release-please pull request run the full Windows suite. Windows install smoke runs only when install or packaging paths change, and on every release-please pull request. Dependency and build caches are keyed by lockfile and operating system.

### Included in v0.3.12 (detailed notes)

These notes were listed here before the `v0.3.12` tag and ship in [0.3.12](#0312-2026-12-14). They remain for existing documentation links and are not new changes for the next release.

**Added**

- The release build cross-compiles `stack-windows-x64.exe` and publishes it with its sha256 next to the Linux and macOS binaries. The outfile keeps the `.exe` suffix, and that file is not passed to chmod.
- A new [upgrade questions guide for the old apply placeholder](docs/apply-placeholder-upgrade-questions.md) answers whether the historical placeholder was a usable credential and what to check after upgrading.

**Changed**

- On Windows, Phantom lookup finds `phantom.cmd` and `phantom.bat` when `phantom.exe` is absent. Those shims start through `cmd.exe /e:ON /v:OFF /d /c` with each argument quoted, so a secret name or path cannot break out of the command. `phantom.exe` still wins when both are installed and is spawned with no shell. The published Windows release file the smoke downloads is `stack-windows-x64.exe`.
- Affected test selection ignores a trailing carriage return on a path, so a Windows checkout of a docs-only fixture no longer selects the full suite.
- Pull requests and the merge queue now report `Gate (linux)`, `Gate (windows)` and `Gate (macos)` next to CI Gate. Windows and macOS run typecheck and the affected tests when the diff touches path handling, shell scripts, installers, manifests, lockfiles or the workflow. Install smoke on each OS runs on a pull request only for those paths. A published-release smoke downloads the checksum first and refuses to run the binary when the checksum is missing or wrong. The daily run still smoke-tests this commit and the latest release on all three OS.
- A push to `main` runs CI again. The workflow had no `push` trigger, so a merge onto `main` started Scorecard, CodeQL and Coverage and did not start `ci.yml`. The full suite stays on the daily schedule. The push secret scan uses the previous tip from the push event.
- The apply placeholder terminology and wiring history docs now name the two historical `phantom add` calls (with and without `--rotate`) and call the old value a dummy value that was never stored. The review checklist says to review the affected wiring for the required secret names and providers.
- The apply changelog reader glossary now lists `present` and `missing` as separate rows. `present` only confirms a declared secret name exists in a readable vault, and says nothing about whether its value is valid.

**Fixed**

- A Windows `.cmd` or `.bat` Phantom shim is not started when `SystemRoot` is unset. Stack no longer falls back to a bare `cmd.exe`.
- The coverage diagnostic stops a stalled test module on Bun 1.2.0. That runtime ignores `spawnSync` timeouts and reports a nonzero exit as a `SystemError`, so the deadline never fired and the scheduled Bun 1.2.0 job failed the timeout regression.

**Testing**

- Added coverage for the fleet reds report, the apply placeholder guides, the Phantom wire documentation guides and the site changelog parser (inline code, multi-entry versions, Unicode, TODO markers).
- The Phantom wire comment-context test now derives the covered handlers from the materializer's `WEBHOOK_PROVIDERS` set and checks that, in each generated stub, the body read precedes the verification reminder and the reminder precedes the success response.
- Added a Phantom wire test that keeps every line of the generated `TODO(security)` signature reminder commented in the Stripe, Clerk, Supabase, GitHub and generic webhook stubs, so generated handlers cannot ship executable code in that block.
- The site changelog inline-code test lexes the changelog once for all releases instead of once per release, so it no longer approaches the default 5 second test timeout as the changelog grows.

### Included in v0.3.11 (detailed notes)

These notes were listed here before the `v0.3.11` tag and ship in [0.3.11](#0311-2026-11-24). They remain for existing documentation links and are not new changes for the next release.

**Added**

- The README links [The Dev Shack](https://discord.gg/jBQrSU6XeD) on Discord. `node scripts/setup.mjs` sets up a clone on macOS, Windows, and Linux (idempotent, no prompts) and smoke-tests `stack providers --json`. `bash scripts/setup.sh` and `scripts/setup.ps1` call it.
- Install steps for macOS, Linux, and Windows are separate headings in the README and CONTRIBUTING. Windows uses `irm https://stack.ashlr.ai/install.ps1 | iex`. Phantom lookup on Windows follows PATHEXT, including `.cmd` shims.
- The npm `stack` command maps Windows x64 to `binaries/stack-windows-x64.exe` and Windows arm64 to `binaries/stack-windows-arm64.exe`. An unknown platform exits with the supported list. When the release exe is not in the package yet, the command runs `dist/index.js`.
- The README now lists the available options for every CLI command and subcommand.
- `stack status` and `stack doctor` end with one plain next step, also in JSON as `next_step` (`summary`, `command`).
- `stack doctor --ecosystem --json` gives each missing tool a `fix` with a summary and a command, or `null`.
- The README documents exit codes (0 ok, 1 failed, 2 doctor issues) and the JSON output of `list` and `status`.
- Contributing now has a "Run the gate locally" section with the exact commands the required check runs, and lists what you need installed (git, Bun, Node.js 20+).
- The README JSON table now lists all 13 `ashlr.stack.*/v1` outputs, not just `list` and `status`.
- The plugin, site and telemetry-worker READMEs now say how they fit in the Ashlr ecosystem and point to the contributor path.
- Contributing now says what to expect at merge time: a first PR from a fork waits for a maintainer to approve its workflow runs, no approving review is required, and the merge queue retests and squash-merges without a rebase.
- The agent references (`llms.txt`, `llms-full.txt`) and the site's "For AI agents" page now give the same merge-time expectations for fork PRs.
- The site FAQ now answers how to contribute a fix, alone or with a coding agent: the shared contributor path, the CI Gate commands and what to expect at merge time.
- The repo's root `llms.txt` now has a "Work on this repo" section with the install, CI Gate, lint and docs-check commands, and its contributor summary matches the published `llms.txt`.

**Changed**

- The diff secret scan fails closed when a pull request or merge queue run has no base commit. It no longer scans only the newest commit in that case. A scheduled run still scans the newest commit, and fails if that parent is missing.
- CI Gate on a pull request from a fork no longer needs a cache write. The Bun install cache is restored when one exists and saved only for a same-repository pull request, the merge queue, or a scheduled run. The secret scans fetch a missing base commit from this repository before they diff, so a stale fork is still scanned on the commits it added.
- Related notes are consolidated into the [apply changelog reader guide](docs/apply-changelog-reader-guide.md), [changelog mirroring guide](docs/changelog-mirroring.md), [site changelog review](docs/site-changelog-review.md), and [Phantom wiring page](docs/phantom-wiring-status.md), with duplicate pages removed and their regression coverage retained in the guide tests.
- Installation guides, MCP setup examples and agent references now record published version 0.3.10 and its Node.js 20 minimum, while keeping older verification results clearly dated.
- Regression checks now cover more command help, unknown commands, fleet reports, wiring documentation, repository checks and Git hooks; coverage and security scans also run after merges to main.
- `stack list --json` and `stack status --json` report failures as `ashlr.stack.error/v1` with exit code 1.
- The README starts with one read-only command, `stack providers --json`, that needs no account or key.
- The swap guide explains that same-category providers can be swapped; a pair without a preset warns and skips aliases.
- Contributor guidance now lets agent PRs add lines to Unreleased in `CHANGELOG.md`.
- The strategy page and docs roadmap now show the current command, provider, template and tool counts instead of the old v0.1 numbers, and give the install script as the install route instead of a Homebrew tap that does not exist yet.
- The pull request template points to the local gate commands and says to mirror changelog edits to the site copy.
- `SUPPORT.md` now says where to ask a question, report a bug, request a provider or report a security issue.
- The install, quickstart and compare pages now take their MCP tool and provider counts from the generated site facts instead of hard-coded numbers.
- `STACK.md` now treats the landing hero as a scope rule (change it only in a PR about the hero and check the built page) instead of a human sign-off.
- The Ashlr ecosystem section is no longer duplicated in the agent guide and `llms.txt`.
- The telemetry docs (site telemetry and privacy pages, `docs/PRIVACY.md`, `llms-full.txt`) now say what the code does: telemetry is off unless you run `stack telemetry enable`, and there is no default endpoint.
- The MCP package README and `llms-full.txt` document the local lane bridge (`packages/mcp/src/local-lane.ts`): loopback only, `<server>__<tool>` names, and that it exposes mutating tools to any local process.
- The docs index and `llms-full.txt` no longer say Stack writes `.env`: `stack import` only reads it, and `stack env export --example` writes `.env.example`.
- The CI Gate summary in the agent references and the "For AI agents" page now lists `bun run check:crypto`.
- The docs index no longer links the November 7 release train snapshot, which still showed Stack at 0.3.8 with a failed release; `docs/RELEASE.md` records the current npm publication.

**Fixed**

- Diagnostic references distinguish local `status` probes from provider health checks and document the reconcile exit codes: human drift exits 2, while `--reconcile --json` reports drift with exit 0. The README upgrade JSON reference includes `upgraded` after a successful `--apply`.
- Wiring guides now use the supported `stack apply --noWire` option to skip secret checks and webhook stubs.
- Contributor guidance correctly lists all six workspace packages.
- Contributing now warns not to run `scripts/publish.sh` by hand (it publishes packages and pushes a tag); contributors push branches with plain `git push`.
- The Phantom wire assumptions doc links `listSecrets` and the `stack apply` wiring call at their current source lines, and a new test checks that every symbol line link in `docs/` still lands on that symbol's declaration.

---

The notes below were already included in v0.3.10. They remain here to preserve existing documentation links and are not new changes for the next release.

### Changed

- `stack apply` does not create placeholder secrets. After at least one provider succeeds, wiring checks secret names for every provider in the recipe, including providers that failed; a missing name does not itself fail apply, while provider failures do. Wiring can also create webhook stubs for those recipe providers, even if the vault is unreadable. Supply required missing secrets as real values through Phantom; `--noWire` skips both checks and stubs.

### Fixed

- Fleet JSONL reads (`stack fleet` diagnostics) now enforce the byte cap while reading: a non-tail read grows one buffer up to the cap, probes a single extra byte to detect an oversized or growing source, and rejects an invalid cap (negative or non-integer) instead of reading the whole file first (#360).
- The release workflow renders the Homebrew formula placeholders (`$VERSION$` and the per-platform `$SHA_*$` values) as literals through `sed`, so the generated formula no longer depends on shell quoting of the `$` delimiters (#354).
- The MCP Registry workflow runs only for stable releases or a manual dispatch on an exact tag, checks that the release is complete and reconciles registry state before publishing once (`scripts/mcp-registry-gate.mjs`). Release evidence uses unauthenticated API reads, so a rate limit or outage fails closed; retry the exact-tag dispatch (#363).

### Documentation

- Setup, README and package READMEs separate the source version from the recorded npm publication (0.3.1 for `@ashlr/stack-core`, `@ashlr/stack` and `ashlr-stack-mcp`) and state that the published CLI and MCP packages declare Node.js 20 or newer. Source development uses Bun (#356, #361, #363).

## 0.3.21 (2026-12-19)

Maintenance release. v0.3.20 was tagged but its full-suite CI failed, so it was never published; this release carries the [0.3.20](#0320-2026-12-19) changes listed below.

### Fixed

- The CLI and MCP bundles load on Bun 1.2.0, the oldest supported Bun, again. Bun 1.2.0 built a module that was both lazily and statically imported into a chunk that exported a name twice, so Node refused to load `stack` and `ashlr-stack-mcp`; no module is imported both ways any more (#2009).

## 0.3.20 (2026-12-19)

Maintenance release with the changes merged since v0.3.19 (#1884 to #2007). The detailed notes stay under Unreleased → Since v0.3.16 to preserve existing documentation links.

### Changed

- Faster CLI and MCP starts: the CLI imports `@ashlr/stack-core` modules by subpath, the builds split so lazy imports stay lazy, and `ashlr-stack-mcp` no longer bundles Ajv.
- More failures name what happened and the exact command to run next, across the CLI, the MCP server's resource errors, provider API refusals and network errors.

### Fixed

- `stack doctor`, `stack remove` and `stack open` use the provider a service entry names and report an unreadable or malformed `.stack.toml` instead of treating it as missing.

## 0.3.19 (2026-12-17)

Fix release. The detailed notes stay under Unreleased → Since v0.3.16 to preserve existing documentation links.

### Fixed

- Resolved Bun 1.2.0 compatibility failures in `spawnSync` handling and the OAuth callback server teardown hang so the full Bun 1.2.0 test suite passes cleanly (#1882).

## 0.3.18 (2026-12-17)

Fix release. The detailed notes stay under Unreleased → Since v0.3.16 to preserve existing documentation links.

### Fixed

- The changelog keeps its Unreleased notes after a release, and two MCP tests pass on Windows (the local catalog test pins `USERPROFILE` and `STACK_REGISTRY_DIR`; the bundle test skips the POSIX execute-bit check on win32) (#1880).

## 0.3.17 (2026-12-17)

Error-message and contributor-tooling release. The detailed notes for this release are listed under Unreleased → Since v0.3.16, which stays in place to preserve existing documentation links.

### Changed

- CLI and MCP error messages name what was refused and how to fix it: unknown options list what the command accepts, stray positionals point at the right flag, missing arguments print the exact usage, and provider API refusals give the HTTP status and the fix.

## 0.3.16 (2026-12-14)

The v0.3.15 release was refused by CI. This release carries the 0.3.15 changes plus one fix.

### Fixed

- The auto-revert script treats only a failed spawn as fatal, so a refused gh call keeps its exit status on Bun 1.2 and the settle loop retries instead of stopping (#1659).

## 0.3.15 (2026-12-14)

Release tooling and CI only; the CLI, core and MCP code is unchanged from 0.3.14.

### Changed

- Release binaries get GitHub build provenance attestations (#1654).
- The published-release install smoke no longer reads the release asset list or skips a missing Windows asset. `v0.3.14` publishes `stack-windows-x64.exe`, so every platform now downloads its asset and checksum and refuses to run the binary when either is missing or does not match (#1652).
- Prod deploy and publish require the full gate green on the exact SHA, and the merge queue and auto-revert paths were hardened (#1645, #1647, #1648, #1649, #1651, #1655).

### Documentation

- README and docs site point at the published 0.3.14 packages (#1653).

## 0.3.14 (2026-12-14)

The v0.3.13 release was refused by CI. This release fixes that Windows fleet-gc classification, the Biome formatting that blocked lint, and the MCP registry test that failed on macOS and in coverage because `devNull` was not imported.

### Fixed

- `fleet-gc` on Windows runs a gh or lsof script stand-in, so a merged RESULT PR is a collect-candidate instead of being preserved.
- lsof hold checks treat `\` and `/` as the same separator.
- The MCP registry git fixture compares its empty config with `devNull` only after importing it.

## 0.3.13 (2026-12-14)

Windows release gate can pass before `stack-windows-x64.exe` exists on the latest published release.

### Fixed

- Git fixtures and `fleet-gc` point `GIT_CONFIG_GLOBAL` at an empty file. Git for Windows rejects the NUL device during `git init`.
- The published-release install smoke reads the latest release asset list first. It skips only for `stack-windows-x64.exe` when every Linux and macOS binary and checksum is already published. Any other missing, renamed, or mismatched asset still refuses to run the binary.

## 0.3.12 (2026-12-14)

Windows x64 release binary and checksum, per-OS CI gates, and Windows path handling for Phantom shims and install paths.

### Added

- The release build cross-compiles `stack-windows-x64.exe` and publishes it with its sha256 next to the Linux and macOS binaries. The outfile keeps the `.exe` suffix, and that file is not passed to chmod.

### Changed

- Pull requests and the merge queue report `Gate (linux)`, `Gate (windows)` and `Gate (macos)` beside CI Gate. A published-release smoke downloads the checksum first and refuses to run the binary when the checksum is missing or wrong.

### Fixed

- `commitInstallPath` joins with the separator of the requested OS, so a Windows runner keeps a Linux install path as `/home/runner/.ashlr/bin/stack`.
- A Windows `.cmd` or `.bat` Phantom shim is not started when `SystemRoot` is unset.

## 0.3.11 (2026-11-24)

Contributor setup on macOS, Windows and Linux, clearer next steps from `stack status` and `stack doctor`, and a stricter diff secret scan.

### Added

- `node scripts/setup.mjs` sets up a clone on macOS, Windows, and Linux and smoke-tests `stack providers --json`. `bash scripts/setup.sh` and `scripts/setup.ps1` call it.
- The npm `stack` command maps Windows x64 and arm64 to their release binaries and falls back to `dist/index.js` when the binary is not in the package.
- `stack status` and `stack doctor` end with one plain next step, also in JSON as `next_step`. `stack doctor --ecosystem --json` gives each missing tool a `fix`.
- The README lists every CLI command's options, the exit codes, and all 13 `ashlr.stack.*/v1` JSON outputs.

### Changed

- The diff secret scan fails closed when a pull request or merge queue run has no base commit.
- CI Gate on a pull request from a fork no longer needs a cache write.

## 0.3.10 (2026-11-10)

### Added

- `stack fleet sheet-status` reports each sheet's last successful sync and staleness, and reconciles one failed execution; `stack worktree-disk` ranks registered worktrees by disk usage (read-only).
- Core exports fleet sheet-status and stage-retry helpers.

### Fixed

- `stack --help` on an unknown subcommand path reports the unknown command instead of printing top-level help.
- The release workflow dispatches the full CI suite on the tagged commit when no qualifying run exists, so a tag push no longer stalls before npm publish and the GitHub release (#1326).
- Release and MCP registry dispatch workflows receive zero-human-steps security hardening (#1068, #1069).

### Testing

- Regression coverage expands across changelog parsing fixtures, phantom-wire boundaries, structured-data Unicode handling, webhook examples, MCP argument validation and fleet job reports.

## 0.3.9 (2026-11-08)

### Added

- `stack fleet match` matches jobs to agent capabilities, and `stack fleet gc` reports stale worktrees for review.
- Core exports fleet capability matching and job-run observability helpers.
- Fleet documentation covers recovery, local models, release status, repository hygiene, and job prompts.

### Fixed

- HTTP response handling and fleet command output receive robustness improvements.
- CI coverage and release checks receive maintenance fixes.

## 0.3.8 (2026-11-07)

### Changed

- Test fixtures share executable setup across CLI and core tests, improving isolation and portability.

### Testing

- Expanded coverage for `stack apply` when secrets are missing, Phantom is unavailable, or wiring fails, and for changelog parsing and ordering.

## 0.3.7 (2026-11-06)

### Fixed

- Fleet silent-run reads (`stack fleet` diagnostics) opt in to a short-read check: a non-tail read that reaches EOF before the file size observed at open is rejected as an incomplete source instead of being parsed as a truncated log (#297).

### Documentation

- Setup docs and site facts record the independently verified 0.3.6 npm publication; the source version moves to 0.3.7 while the recorded public version stays 0.3.6 until a later publication is verified.
- Changelog parser coverage adds fixtures for CRLF, empty, hyphenated, horizontal-rule, bold-entry and multi-version layouts.

## 0.3.6 (2026-11-06)

### Fixed

- The local MCP bridge closes its owned native HTTP connections before legacy Bun releases the server handle, awaits the actual server close event, and shares one shutdown promise across concurrent and repeated calls. The idle keepalive, unrelated socket and immediate port-reuse checks retain their five-second bound.

## 0.3.5 (2026-11-06)

### Fixed

- The idle MCP bridge shutdown regression waits for an actual keepalive exchange before closing the accepted connection and continues consuming remote EOF. This removes Linux accept ordering and Bun 1.2 paused-reader races while retaining the five-second bound, unrelated-socket echo and port-reuse assertions.
- The isolated npm upgrade fixture resolves Node through the same PATH as the real health-check runner, including runtime paths containing spaces; installation, rollback and cleanup checks remain unchanged.

## 0.3.4 (2026-11-06)

### Fixed

- The local MCP lane bridge closes its own keepalive connections before releasing upstream clients, allowing shutdown to finish on Bun 1.2 without affecting unrelated sockets.
- Release changelog fixtures and version assertions track the current source while preserving no-final-newline parser coverage.

## 0.3.3 (2026-11-05)

This source candidate carries forward the 0.3.2 main-line release and subsequent integrated changes. The apply behavior described under Unreleased also ships in this candidate; that entry remains there while documentation links to it.

### Fixed

- The MCP server exits when its host closes stdin, and optional tool arguments reject JSON `null` as a type error.
- `stack scan` aligns next-step suggestions under their heading.
- Fleet JSONL reads enforce their byte limit, including short reads and growing inputs; Homebrew formula rendering preserves literal placeholders.

### Changed

- Release qualification requires CI evidence for the exact immutable tagged source, and registry publication reconciles release state before publishing.
- Documentation distinguishes source capabilities from published versions and provider acceptance.

## 0.3.2 (2026-11-04)

This release carries main forward from 0.3.0. The 0.3.1 packages were published from a documentation-only release branch, so 0.3.2 is the first release whose source is the main line since 0.3.0.

### Added

- `packages/mcp/src/local-lane.ts` runs the locus, lexicon and stack MCP servers as stdio children and republishes their tools as `<server>__<tool>` on loopback only. It exposes mutating tools, and any local process can call the endpoint.
- Agent entry points: root `llms.txt`, copy-paste agent commands in the docs and README, and PNG social cards for link previews (#487, #489, #490).

## 0.3.0 (2026-10-31)

### Added

- Fleet diagnostics: lanes, supply, latency, lag, waste, reds, silent jobs, collisions, delivery lag, stuck jobs, SLOs, activity, stream, graph and bets, with grouped `stack fleet` routes. These inspect existing operational data; they do not establish automatic repair or fleet deployment.
- `stack doctor --repos` reports default-branch CI and open PR counts through gh. Only --json may be combined with this mode.
- Core exports a JSON-safe STACK_MANIFEST component/version descriptor. It describes source distributions, not installed or published versions.
- `stack upgrade --apply` supports npm global upgrades with health checks and rollback; --dry-run remains non-installing. Review installer constraints before use.
### Changed and fixed

- CLI lazily loads the selected command rather than all commands at startup.
- Status probes overlap at bounded concurrency and report timeout/error uncertainty instead of treating failed vault probes as zero secrets. Timed-out Phantom process groups are terminated.
- Apply wiring checks existing secret names without storing placeholders; unreadable vaults are reported as skipped, not missing. Provider setup may still persist real credentials through its own workflow.
- MCP compacts valid JSON formatting while preserving fields and number spelling; diagnostics remain readable.
- MCP binary resolution ignores directory-valued package binaries and falls back to PATH (#306).
### Compatibility notes

- MCP scan/import paths must remain within selected cwd after symlink resolution. For another project, supply that project's absolute cwd rather than an escaping path.
- MCP recipe IDs must be filename stems using letters, digits, underscores or hyphens.
- .env import now rejects malformed assignments, duplicate names and unterminated quoted values before any import. Correct ambiguous files rather than relying on former partial parsing.
- Scan refuses malformed package.json rather than presenting partial results as complete; nonexistent scan directories are errors.
- Existing status consumers must tolerate additive error fields. Existing command names remain; new fleet names are additive.

### Changed

- After at least one provider succeeds, `stack apply` wiring checks the recipe's secret names without creating placeholders or filling missing values. Provider setup may store real values separately. When the vault is readable, wiring reports missing secret names; each required missing value needs user action: run `phantom add <NAME>` in a trusted terminal and enter the real value. Missing names alone do not make apply fail, so an applied recipe is not proof that every required secret is present. If the vault cannot be read, providers are reported as skipped instead of being identified as missing.

  For example, with `OPENAI_API_KEY` missing and no webhooks, the wiring output is:

  ```text
    secrets in vault 0 · missing 1 · webhooks 0
    (not in Phantom: OPENAI_API_KEY — store with `phantom add <NAME>`)
  ```

  Replace `<NAME>` with `OPENAI_API_KEY` when running the command; enter the real value in the trusted terminal. The wiring step does not store a placeholder.

  If the vault cannot be read, the same recipe instead reports:

  ```text
    secrets in vault 0 · missing 0 · webhooks 0 · skipped 1
    (phantom-wire skipped: openai)
  ```

  These zero counts cover only checked names; they do not establish that the vault is empty or that no values are missing. Unknown providers are also skipped. `--noWire` skips the vault check and webhook stubs and prints no wiring summary.

- `stack status` runs its Phantom version and vault-count probes together with the config read (at most 3 at once). Each Phantom probe is capped at 2 s and killed on timeout; the config read has no timeout, as before. A timeout is now visible: human output shows `(timed out after 2s)`, and `--json` keeps `secret_count: null` but adds `secret_count_error: "timeout"` or `"error"` (and `installed_error: "timeout"` when `phantom --version` timed out). Additive only, and absent when everything answers. A timed out version probe is not cached as not installed. Normal output is unchanged. On a synthetic slow-phantom fixture the median dropped from 385.5 ms to 223.0 ms.
- With no `.phantom.toml`, `stack status --json` still reports `secret_count: null` and now also reports `secret_count_error: "error"`.
- A timed out Phantom probe now kills its whole process group, so a grandchild holding stdout or stderr can no longer stretch the 2 s cap.

## 0.2.2 (2026-10-25)

0.2.1 was tagged but its npm publish failed, so nothing from 0.2.1 reached npm. 0.2.2 supersedes it: it ships everything listed here and under 0.2.1 below. Source versions (core, cli, mcp, `server.json`, `VERSION` in `packages/cli/src/index.ts`) are 0.2.2, which `scripts/publish.sh` checks before it publishes core, then cli, then mcp.

### Changed

- Release: npm publishing relies only on npm trusted publishing (OIDC) with provenance. The workflow no longer passes the `NPM_TOKEN` secret as `NODE_AUTH_TOKEN`, so a failed OIDC exchange stops the release instead of falling back to a token without write access.

- Site: removed the unused `@vercel/analytics` package (and five other unused site dependencies). Analytics still loads via the inline script tag in `packages/site/src/layouts/Base.astro`, so nothing changes at runtime.
- `stack doctor --ecosystem --fix --apply locus` no longer runs locus (it was always refused, because locus requires `LOCUS_CONTROL_CAPABILITY` and Stack passes only `LOCUS_HOME`). Stack now reports outcome `manual` with the reason and prints `locus doctor --fix --apply` for you to run directly. Stack deliberately never forwards that capability or any token. The preview still runs and lists `manual_apply` for locus; other selected tools still apply, and `manual` never stops the run or changes the exit code.

### Added

- `stack doctor --ecosystem --install [tools]` prints the exact install commands for missing or outdated companions (phantom, locus, lexicon, ashlr-md) in a safe order, and runs nothing. `--apply <tools>` runs the steps for the named tools only, stops at the first non-zero exit, and passes package managers only the base env allowlist (no tokens, no `LOCUS_CONTROL_CAPABILITY`), each as a fixed argv with no shell. Node 22.15+ is checked first, locus installs from source with cargo while npm `locus-cli` 0.5.0 is broken, and the closing `phm doctor` treats exit 1 for a missing optional companion as expected. `--json` gives `{mode, plan, outcome}` inside the `ashlr.doctor` v1 wrapper.
- Every `stack doctor --json` mode (services, errors, `--ecosystem`, `--ecosystem --fix`, `--reconcile`) carries the shared `ashlr.doctor` v1 wrapper: `kind`, `schema_version`, `tool`, `status` (ok, warn or fail), `native_status` and `checks`. Additive: existing fields and exit codes are unchanged. The wrapper rules are the new `doctor` section of `contract/ashlr-handshake.v1.json` (re-pinned), with the per-tool mapping table in docs/ashlr-handshake.md.
- `stack doctor --ecosystem` checks each companion's `--ashlr-handshake` against the v1 contract. A tool that drifts is shown as `contract drift` with up to three short problems (`--json`: `contract`, `contract_problems`) and a Next steps line to upgrade it, and `--fix` never runs a drifting tool. Informational only; the run never fails on drift.
- Handshake conformance kit: `contract/ashlr-handshake.v1.json` is the canonical machine-readable `--ashlr-handshake` v1 contract (pinned by sha256), with a dependency-free checker (`lib/handshake-conformance.ts`) and gated capabilities that map to the argv other tools run (`doctor-fix` means `doctor --fix --json`). Stack's test validates its own handshake and that `stack doctor --ecosystem --fix` uses the contract argv. Other tools vendor the file and run the same check. Docs: docs/ashlr-handshake.md.
- `stack doctor --ecosystem --fix` now also covers lexicon (`lexicon doctor --fix`) and Ashlr MD (`mdopener-mcp doctor --fix`), each still gated on its `doctor-fix` handshake capability, with the same read-only preview and per-tool `--apply` (`--apply locus,lexicon,ashlr-md`). Lexicon sees `LEXICON_PATH`, `XDG_CONFIG_HOME` and `APPDATA` so it finds the same files; nothing secret is passed. Any non-zero exit stops the apply run, including exit 2 (a usage error, labelled as such).
- `stack doctor --ecosystem --fix` previews each companion's own `doctor --fix` and changes nothing. A tool is included only when its `--ashlr-handshake` advertises `doctor-fix` (locus today; the table in `lib/doctor-fix.ts` takes lexicon and ashlr-md once they ship it). Locus's preview (`locus doctor --fix --json`, documented as writing nothing) runs and is summarized as counts. A tool without the capability is shown as info, never version-guessed.
- `--apply <tools>` (for example `--apply locus`) runs each named tool's own apply command (`locus doctor --fix --apply`) in order. It stops at the first refusal or non-zero exit and marks later tools `not_run`. A bare `--apply`, an unknown name or a tool without the capability refuses before anything runs and lists the eligible tools. Stack never adds capabilities or tokens: each companion gets the `stack exec --as` environment allowlist plus the variable that selects its store (`LOCUS_HOME`), argv only, no shell, timeouts and capped output. `--json` returns `{mode, tools:[{tool, capability, command, preview, outcome}], stopped_at}`. `stack doctor --fix` without `--ecosystem` is unchanged.
- `stack exec --as <alias> -- <cmd>` checks which Locus binding is pinned (`locus whoami --json`) and refuses with exit 1 before Phantom or the command starts unless it is `<alias>`, sealed and not frozen. A mismatch, no pin, a frozen pin, Locus missing, or output Stack cannot confirm all refuse with a `locus enter <alias>` hint. The probe runs without a shell, with a 5 s timeout, a minimal environment (no secrets or tokens), no stdin and capped stdout, and reads only the alias. Messages never echo junk input or print credential references. Without `--as`, nothing changes.
- `stack doctor --ecosystem` suggests `locus doctor --fix` under "Next steps" (and in `--json` as `next_steps`) when locus reports health other than `ok` and advertises the `doctor-fix` handshake capability. Healthy locus, or a locus without that capability, gets no suggestion.
- `stack doctor --ecosystem` lists the installed Ashlr tools (phantom, phantom-secrets, locus, lexicon, ashlr-md, ashlr-plugin) by asking each for `--ashlr-handshake --json`: name, version and capabilities, in text and `--json`. Each probe has a 2 second timeout and gets only PATH/HOME/locale from the environment, never secrets. A missing tool, or one too old to answer, is reported and never fails the run.
- `stack --ashlr-handshake` prints the Ashlr companion handshake v1: name, version, protocols, capabilities, local health (phantom on PATH, `.stack.toml` present) and the files Stack may edit, as one JSON object. No network, no secrets. Contract: docs/ashlr-handshake.md.

### Templates

- **`litellm-gateway` template.** Provider key slots (OpenAI, Anthropic, xAI, DeepSeek) for a LiteLLM gateway that holds Phantom placeholders instead of real keys, with a README carrying the pin, isolation and Cursor guidance. Experimental: the placeholder flow is not yet verified against a mock upstream.
- `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` and `OLLAMA_HOST` now override the hosts used by the `anthropic` and `openai` key checks and the `--synth` Ollama fallback, so a LiteLLM gateway or Phantom proxy can sit in front. Defaults are unchanged.
- **`temporal-worker-phantom` template.** Guidance for a Temporal worker whose credentials come from Phantom (`phantom exec`), with no services declared because Stack has no Temporal provider. Experimental: not run against a Temporal cluster.

### Round 9: usage errors an agent can act on

Covers #67, #68, #70, #73, #74, #75 and #76 together with the sections below.

- **An option before the subcommand is refused.** `stack --json list` passed the unknown-option guard, because the root declares `--json` for `stack --version`, and citty never hands a subcommand the options typed before its name: `list` printed the human error and `stack env --json show` the human report. An option before a subcommand name now exits 1. When the subcommand takes it, the message says where it goes (`Option --json goes after the subcommand: run \`stack list --json\``); otherwise it is an unknown option for that subcommand (`stack -v list`). With `--json` on the line the message is also `{"error": ...}` on stdout.
- **A missing argument under `--json` is a JSON error.** `stack info --json` with no service printed the usage text on stdout, so an agent parsing it got no JSON. A usage error that citty raises (a missing required positional) now prints `{"error": "Missing required positional argument: SERVICE. Run \`stack info --help\` for usage."}` on stdout and the same line on stderr when `--json` is on the line (exit 1). Without `--json` the usage text is unchanged.
- **`stack add <typo>` outside a project says the provider is unknown.** It checked for `.stack.toml` first, so `stack add supabse` answered "Run `stack init` first." and only after init said the provider did not exist. The provider name (and a missing name without a terminal) is now checked before the project, and a name within two edits of a real provider ends with `Did you mean supabase? Run \`stack add supabase\`.`
- **`stack recommend db --k -1` names the value.** citty reads `-1` after `--k` as a short option, so the message said `Invalid --k with no value`. It now says `Invalid --k "-1"`, as `--k=-1` already did.
- **`stack onboard --client <unknown>` exits 1.** It exited 2, unlike every other usage error, and printed nothing on stdout with `--json`. It now exits 1 and, with `--json`, prints `{"error": "Unknown client: ..."}`. `stack onboard --undo --json` with nothing to undo prints the same kind of error object.
- **MCP: `stack_status` takes `cwd`.** It reads `.stack.toml` in its working directory like the other project-scoped tools, but refused `cwd`, so a server started outside the project could only report `.stack.toml missing`. It now accepts the same optional absolute `cwd` (`packages/mcp/README.md`).

### Silent acceptance

- **`stack providers --category <category>`.** Only `recommend` could filter by category, so an agent asking which databases Stack supports listed all 39 providers and filtered them itself. `stack providers --category database` (any case) lists one category; with `--json` the report carries `category` and `total` counts that category. An unknown category exits 1 and names the valid ones (`{"error": ...}` on stdout with `--json`). `stack_providers` takes `category`.
- **`stack upgrade --json`.** `stack_upgrade` returned a clack banner ("A newer version is available.") that an agent had to scrape for the versions. `stack upgrade --json` prints `ashlr.stack.upgrade/v1` with `current`, `latest`, `status` (`up_to_date`, `update_available`, `ahead`) and the `install` command, and installs nothing; a registry failure prints `{"error": ...}` with exit 1. `stack_upgrade` always passes `--json`.
- **`stack import --json` names what was stored and skipped.** `stack_import` returned a banner and a count ("Imported 3 secret(s)"), so an agent could not tell which names reached Phantom, which were already in the vault and left unchanged, and which were dropped for having no value (those were never reported at all). `stack import --json` prints `ashlr.stack.import/v1` with `stored`, `skipped_existing`, `skipped_empty`, the detected `providers`, `unattributed` names and `services_added`/`services_kept`, names only. An error prints `{"error": ...}` with exit 1 and, after a partial write, the names already `stored`. `stack_import` always passes `--json`.
- **`stack env diff --json`.** `stack_env_diff` was the one vault check with no JSON form, so an agent got a clack banner and red circles to scrape. `stack env diff --json` prints `ashlr.stack.env-diff/v1`: `ok`, each missing secret name with the service that declares it, and totals (names only, never values). It still exits 1 when anything is missing, so a CI gate works either way; a missing project or Phantom prints `{"error": ...}`. `stack_env_diff` takes `json` like `stack_env_show`.
- **`stack remove --json` names the secrets Phantom kept.** Phantom Secrets removes nothing without an attached terminal, so every `stack_remove` MCP call left the service's secrets stored while its output was a clack banner ending "Removed openai locally", and an agent reported a full cleanup. `stack remove` (with `--all` and `--allOrphans` too) now takes `--json`: it never prompts and prints one `ashlr.stack.remove/v1` object listing each removed service with `secrets_removed`, `secrets_kept` and `mcp_removed`, plus a top-level `secrets_kept` for the user to clear with `phantom remove` in a terminal. An unknown service, a missing `.stack.toml` or a missing Phantom prints `{"error": ...}` and exits 1 without changing anything. `stack_remove` always passes `--json`.
- **Extra arguments exit 1 instead of being dropped.** citty keeps only the positionals a command declares and drops the rest, so `stack recommend build a saas` searched for "build" alone, `stack add supabase neon` added only supabase, and `stack providers nope` listed every provider with exit 0. A positional with no slot now exits 1 with `Unexpected argument "a" for \`stack recommend\`, which takes <query>. Quote a value that contains spaces, or run the command once per value.` (`{"error": ...}` on stdout with `--json`). Values of options such as `--region us-east-1` are not counted. (`packages/cli/src/lib/unknown-flags.ts`)
- **Unknown CLI options exit 1 instead of being ignored.** citty parses options a command does not declare and never complains, so `stack list --jsn` printed the human list with exit 0, `stack upgrade --json` printed its banner, and `stack --bogus` printed the welcome banner. Every command now refuses an option it does not declare, names the closest real one (`Did you mean --json?`) and points at its `--help`; with `--json` on the line the message is also `{"error": ...}` on stdout. Everything after `--`, `stack exec`'s forwarded command, `--no-<flag>` negation and negative numbers are left alone. Bare `stack env`, `stack templates` and `stack projects` now declare the options of the subcommand they run (`show`, `list`, `list`). A test checks that every argv the MCP server builds passes the guard. (`packages/cli/src/lib/unknown-flags.ts`)
- **`stack scan` without a terminal prints its report.** It printed only a "no TTY detected" hint and exited 0, so an agent got neither results nor an error. Plain `stack scan` now prints the same read-only report (detections and `stack add` next steps, nothing written); `stack scan --auto` without `--yes` exits 1, since it would ask before each add.
- **MCP: `stack_recommend {"k": 0}` is no longer the default of 6.** A zero `k` was dropped as falsy and a negative one reached the CLI as a flag (`Invalid --k with no value`). Every `k` is now passed as `--k=<n>`, so the CLI rejects 0, negatives and fractions by value.
- **MCP: blank strings are rejected.** `stack_info {"service":"  "}` ran `stack info "  "` and `stack_sync {"platform":" "}` ran the sync check with a blank platform. A whitespace-only value now counts as missing for a required argument and is an error for an optional one.

### Output and usage order

- **`stack env export --stdout` prints only the skeleton.** The `stack env export` banner and a `printed to stdout.` outro went to stdout too, so `stack env export --stdout > .env.example` wrote them into the file.
- **Bare `stack exec` says a command is missing.** It checked for `.stack.toml` and Phantom first, so with no command it answered "Run `stack init` first." or the Phantom install hint. It now says `Nothing to run. Usage: stack exec -- <command>` before anything else (exit 1).

### MCP project targeting

- **Project-scoped MCP tools take an optional `cwd`.** The server always ran `stack` in its own working directory and no tool took a project argument, so a host that starts the server outside the project (Claude Desktop, a global Cursor config) could not reach it: `stack_list` answered "No .stack.toml at <server dir>". `stack_init`, `stack_import`, `stack_scan`, `stack_add`, `stack_remove`, `stack_list`, `stack_info`, `stack_status`, `stack_env_show`, `stack_env_diff`, `stack_doctor`, `stack_sync`, `stack_deps`, `stack_recommend` and `stack_apply` now accept `cwd`, an absolute path to an existing directory, and run `stack` there. It is resolved with realpath; a relative path, a missing path or a file is refused with an `isError` result before anything runs. Global tools (`stack_providers`, `stack_projects_list`, `stack_templates_list`, `stack_upgrade`) refuse `cwd` with their own message rather than silently ignoring it or answering "unknown argument". Resources still read the server's working directory.

### Agent dead ends

- **`stack ci` refuses with one actionable line instead of printing help.** Bare `stack ci` printed usage and `No command specified` with exit 1, and its only subcommand `init` is intentionally unavailable (the old workflow needed unattended Phantom Cloud pull, which requires trusted-terminal approval). `stack ci` and `stack ci init` now say what to run instead (`stack doctor` from a trusted terminal, or `stack doctor --reconcile --json` in CI) and exit 1. With `--json` they print `{"error": ...}` on stdout. No workflow is ever written.
- **`stack swap` reports an unknown provider before the Phantom check.** A typo such as `stack swap clerkk auth0` on a machine without Phantom printed the Phantom install hint. Provider names, the category match and the `.stack.toml` entry are now validated first, as in `stack add`.

### Agent-facing output

- **`stack login <provider>` without a terminal says what a person must do.** It stopped at "no valid key in vault and session is non-interactive"; it now gives the same hint as `stack add`, naming `stack login <provider>` as the command to run in the user's own terminal (exit 1).
- **`stack templates list --json` and `stack projects list --json`.** Both ignored `--json` and printed the human banner. They now print one JSON object with no banner: `ashlr.stack.templates/v1` (each template's name and the services it adds) and `ashlr.stack.projects/v1` (each registered project's name, path, project id, template, services and last-seen time). Bare `stack templates --json` and `stack projects --json` print the same reports. The `stack_templates_list` and `stack_projects_list` MCP tools take `json: true`.
- **MCP tools reject argument names they do not declare.** A misspelled key was dropped and the tool ran without it, so `stack_recommend {"query":"db","catgory":"Database"}` returned an unfiltered result as a success. Unknown keys are now an `isError` result that lists the accepted arguments.
- **An unknown template names where to find the real ones.** `stack templates apply <name>` and `stack init --template <name>` now say to run `stack templates list`.
- **`llms-full.txt` lists the `json` input on `stack_info` and `stack_env_show`.** The agent reference still showed `{ service: string }` and `{}` after those tools gained `json: true`.
- **The last lines of a failing command reach a pipe on Bun 1.2.** `outroError` exits the process, and Bun 1.2 dropped stdout still queued at exit, so a piped `stack apply` lost its final `Some providers failed: ...` line, `stack doctor` with many services lost most of its report, and an MCP `stack_add` returned only "Failed." The CLI now writes stdout and stderr synchronously under Bun, as Node already does for pipes, so nothing is pending when it exits.
- **`stack doctor` with no services says so.** A `.stack.toml` with no services printed "All services healthy."; it now prints "No services to check" and how to add one (exit 0).
- **`stack_add` without a terminal says what a person must do.** A provider that needs a pasted key or a browser sign-in failed over MCP with "no valid key in vault and session is non-interactive" (or "No valid Neon API key in vault."). The error now says the session has no terminal and to ask the user to run `stack add <provider>` in their own terminal.
- **`stack info <service> --json` and `stack env show --json`.** One JSON object on stdout with no banner: `ashlr.stack.info/v1` (provider, resource, secret names with `in_vault`, MCP entry, healthcheck result) and `ashlr.stack.env/v1` (secret names per service with `in_vault`, plus `missing` and `orphans`). Values are never printed. A missing project or service prints `{"error": ...}` and exits 1. The `stack_info` and `stack_env_show` MCP tools take `json: true`.

### Vendor-neutral MCP wiring

- **Stack mirrors MCP entries into Cursor and Gemini CLI project configs.** When `.cursor/` or `.gemini/` already exists in the project, `stack add` also writes the server into `.cursor/mcp.json` and `.gemini/settings.json` (Gemini's `httpUrl`/`url` naming, no `type`), and `stack remove` takes it out again. Absent client dirs are never created, other keys and servers are preserved, and an unparseable client file is left untouched without failing the add. A same-name entry the user wrote by hand in one of those files is never replaced, and `stack remove` (or a rolled-back `stack add`) deletes a client entry only when it still matches what Stack mirrored from `.mcp.json`.

- **User-written Cursor and Gemini entries are kept** on `stack add`, `stack remove` and rollback (#60).

### Agent onboarding

- **`stack onboard` detects Codex, Claude Code, Cursor and Gemini CLI and registers the Phantom gateway (`ashlr-hub`, `ashlr mcp`) in each.** It prints a plan by default and writes nothing. `--apply` saves a timestamped backup of each existing config, adds only the `ashlr-hub` entry, keeps every other key, and re-checks each client afterwards. An existing `ashlr-hub` entry that differs is never overwritten. `--undo` restores the saved files byte for byte and refuses any file that changed since it was written. `--client`, `--all` (include clients that are not detected), `--home` and `--json` are supported. It never touches the network or a vendor CLI and writes no secret values.

### Machine-readable output

- **`stack list --json`, `stack providers --json` and `stack deps --json`.** These commands accepted `--json` but ignored it and printed human text with exit 0, so agents could not parse them. Each now prints one JSON object on stdout with no banner or ANSI: `ashlr.stack.list/v1` (project id, template, and each service with provider, resource id, region, secret names and MCP entry), `ashlr.stack.providers/v1` (every registered provider with category, auth kind and docs URL, plus any that failed to load), and `ashlr.stack.deps/v1` (services grouped by category, services whose provider is not registered, and totals). Without a `.stack.toml`, `list --json` and `deps --json` print `{"error": ...}` and exit 1. Human output is unchanged. The `stack_list`, `stack_providers` and `stack_deps` MCP tools take `json: true` for the same output.
- **`stack projects list --json` and `stack templates list --json`.** Both ignored `--json` and printed the decorated human list, so the `stack_projects_list` and `stack_templates_list` MCP tools returned banner text an agent had to scrape. They now print one JSON object: `ashlr.stack.projects/v1` (each registered project with name, path, project id, template, service names and last-seen time) and `ashlr.stack.templates/v1` (each template with its services, providers, secret names and MCP entry). Bare `stack projects --json` and `stack templates --json` do the same. Both MCP tools take `json: true`.

### Usage errors exit non-zero

- **`stack recommend` with no query, or a bad `--k`, exits 1.** No query (or a blank one, as `stack_recommend {"query":"   "}` sends) printed "nothing to recommend" with exit 0, and `--k abc`, `--k 0` or `--k 2.5` were silently replaced by the default of 6. Both now exit 1; `--json` still prints the "Provide a query" payload on stdout, and a bad `--k` names the value on stderr.
- **`stack remove <name>` and `stack open <name>` name the configured services.** An unknown name only said "<name> is not in this stack."; it now lists what is configured, suggests a case-only match ("Did you mean openai?"), or says the stack has no services and to run `stack add <provider>`.
- **`stack projects remove` only reports what it removed.** Any argument starting with `/` printed "Removed ... from registry." with exit 0, even when no project was registered there, and a relative path such as `.` was never matched. It now matches a registered name first, then the argument as a path from the current directory, and exits 1 with a pointer to `stack projects list` when nothing matched. `unregisterProject()` in `@ashlr/stack-core` now returns whether it removed an entry.

### Tests

- The site's agent-facing doc facts are pinned to their sources of truth by a test (#59).

### Release process

- The release workflow runs a pack-and-install preflight on pull requests, and the npm publish no longer waits for the macOS build (#66).

### Install fixes

- **Packed npm tarballs include their bins.** `@ashlr/stack` and `ashlr-stack-mcp` built `dist/` only in `prepublishOnly`, which `npm pack` skips, so a packed tarball had no `dist/` and installing it gave no `stack` or `ashlr-stack-mcp` command. The build now runs in `prepack`, which both `npm pack` and `npm publish` run.
- **Installers state the real provider count (39, not 23)**, and `release-artifacts.test.ts` checks it against the registry and that the site serves the same `install.sh`/`install.ps1` as `scripts/`.
- **`install.sh` says how to get the MCP server after a binary install.** The prebuilt release binary is only `stack`; the installer now prints `npm i -g ashlr-stack-mcp` / `npx -y ashlr-stack-mcp`, and the MCP README no longer says the one-liner always installs both.

### Bug fixes

- **`stack exec` no longer reports a killed command as success.** A wrapped command terminated by a signal (OOM kill, `kill -9`) left the exit code null and `stack exec` exited 0. It now exits 128 + the signal number (137 for SIGKILL) and says which signal. SIGINT, SIGTERM and SIGHUP sent to `stack exec` itself (an agent timeout, a supervisor) are forwarded to the wrapped command instead of killing only the wrapper and leaving the command running.
- **One Ctrl-C reaches a command run by `stack exec` once.** On a terminal, Ctrl-C and hangup already go to the wrapped command (it shares the terminal's process group), and `stack exec` relayed them a second time, so tools that treat a second interrupt as "exit immediately" (terraform's "Two interrupts received") skipped their graceful shutdown. On a terminal `stack exec` now relays only SIGTERM and waits for the command; off a terminal (an agent or supervisor) it still relays SIGINT, SIGTERM and SIGHUP.
- **MCP tools check their input before running the CLI.** A missing required argument reached the CLI as the literal string `undefined` (`stack_add {}` ran `stack add undefined`), and a value starting with `-` was parsed as a flag: `stack_remove {"service":"--all"}` ran `stack remove --all` and targeted every service instead of one. The server now returns an error naming the argument for a missing required field, a wrong type, or a leading `-`, and runs nothing.
- **`stack apply` with a missing recipe writes nothing.** In a directory without `.stack.toml`, `stack apply <id>` for an id that does not exist (or bare `stack apply` with no recipes) auto-ran `stack init` first, leaving `.stack.toml`, `.stack.local.toml`, `.gitignore` and a `~/.stack/projects.json` entry behind before failing. The recipe is now resolved first.
- **`stack apply` and `stack init --template` keep going after a provider fails.** A failed `stack add` exited the process, so later providers never ran, the partial-failure rollback never happened and no summary was printed. Every provider is now tried, each failure is printed, and the run ends with `Some providers failed: <name>: <reason>; ...` and exit 1. A wrong recipe id now also lists the saved ids or says to run `stack recommend "..." --save`.

## 0.2.1 (2026-10-16)

0.2.1 was never published, so everything below ships in it, along with the 2026-10-12 notes further down. Source versions (core, cli, mcp, `server.json`, `VERSION` in `packages/cli/src/index.ts`) are already 0.2.1, which `scripts/publish.sh` checks before it publishes core, then cli, then mcp.

### Setup and release safety

- **Credentials are staged during setup.** New login credentials are written only after materialization succeeds, ordinary inputs are validated before commit, and create-only Phantom refusals no longer strand Stack state. (#26, #28)
- **Release inputs and downstream jobs are guarded.** The release workflow refuses the legacy `npm_otp` input and checks that a tag run publishes the tagged commit. (#38)
- **CLI fixtures run on the Bun 1.2 floor.** (#27)

### Site

- Homepage wrapping, FAQ clipping, ecosystem examples and the Mechanics tab were corrected, and agent-facing claims now match real CLI behavior. (#32, #34, #35, #36, #37)

### Docs

- **Adding a provider** — [docs/adding-a-provider.md](docs/adding-a-provider.md) lists every file a new provider touches, and `provider-parity.test.ts` fails when the loader registry, the catalog and `docs/provider-auth-matrix.md` disagree (#18).

### Bug fixes

- **`stack apply` stops attempting to write placeholder secrets.** The wiring step never writes to the vault or fills in missing values. Provider setup may already store real values; users must supply each required missing value themselves: run `phantom add <NAME>` from a trusted terminal and enter the real value. When the vault is readable, wiring checks names using `phantom list --json` and prints `secrets in vault N · missing M · webhooks K`, plus a `not in Phantom:` line for missing names. If it cannot read the vault, it reports providers as skipped instead of identifying missing names. Previously, wiring ran `phantom add <KEY> TODO_STACK_APPLY --rotate` (then without `--rotate`) for every declared secret. Phantom Secrets refuses values in argv and has no `--rotate`, so every call failed and the printed `envelopes` count was always 0. `WireResult.envelopes` is replaced by `present` and `missing`. (Successor to #33.)

- **Command errors are one line.** A command that fails outside a Stack project (`stack list`, `deps`, `info`, `remove`, ...) now prints `✗ No .stack.toml at <path>. Run \`stack init\` first.` on stderr and exits 1, instead of a stack trace followed by the same message again. `STACK_DEBUG=1` adds the stack. Usage errors still print usage. (`packages/cli/src/lib/run-cli.ts`, #19)

- **CI workflow generation fails closed.** `stack ci init` now exits nonzero without creating or overwriting a workflow because the reviewed Phantom Secrets 0.7.9 source requires trusted-terminal approval for Cloud pull. Existing configuration and file guards remain; `--force` stays available as a compatibility flag and does not enable generation.

- **Stack works with Phantom Secrets 0.7.9.** Phantom 0.7.3+ rejects `phantom add KEY VALUE` (argv is visible to other processes), never replaces a stored name, and only reveals or removes a secret in an attached terminal. Stack still passed values on argv, so every `stack add` failed against the released CLI, and `phantom list`'s table was parsed as secret names. Stack now pipes values to `phantom add KEY --stdin`, treats a repeat of its own identical write as done, reports any other existing name as `PHANTOM_SECRET_EXISTS`, reads names from `phantom list --json`, and has `stack remove` hand Phantom the terminal (or list the secrets Phantom kept). Reading a stored token back is no longer possible, so cached-token reuse falls back to prompting, and token-based healthchecks could not read the token (see the `stack doctor` fix below). `packages/core/src/__tests__/phantom-contract.test.ts` runs the wrapper against a real binary (`STACK_PHANTOM_CONTRACT_BIN=/path/to/phantom bun test phantom-contract`).

- **`stack doctor` no longer calls a stored token missing.** Phantom Secrets 0.7.9 only reveals values in an attached terminal, so every token-based healthcheck reported `<TOKEN> missing from vault` and failed even when the token was stored. Doctor now checks names against `phantom list --json`: a token Phantom holds but would not reveal reports `unchecked` with a pointer to `phantom validate --check-all`, and only a name absent from the vault still fails as missing.

### Agent-facing fixes

- **`npx -y ashlr-stack-mcp` can run tools.** The MCP server spawned `stack` from PATH (absent under npx, and Haskell's `stack` when present). `ashlr-stack-mcp` now depends on `@ashlr/stack` and runs that package's bin with the current runtime; `STACK_BIN` still overrides, PATH is the last resort. Publish order is now core, cli, mcp. (`packages/mcp/src/stack-bin.ts`)
- **`stack status --json` for agents and Phantom.** It prints one `ashlr.stack.status/v1` object: whether a `.stack.toml` exists, whether Phantom is installed and how many secrets it holds, and each service with its provider and secret names. A missing `.stack.toml` or Phantom is reported in the object with exit 0; an unreadable `.stack.toml` prints `{"error": ...}` and exits 1. Before, Phantom parsed the human table and listed zero services. The `stack_status` MCP tool takes `json: true` for the same output. The secret count is `null` when the vault cannot be read, and `stack info` shows `? unknown` instead of calling every secret missing.
- **`stack_scan` over MCP returns results.** It now always passes `--json`; before, every call answered "no TTY detected".
- **`stack recommend --category` matches any case.** `--category database` used to return no hits, because the filter compared against `Database` exactly. An unknown category now exits 1 and lists the valid ones, instead of returning an empty result.
- **`stack sync` rejects an unknown platform first.** `stack sync --platform heroku` said "Unsupported platform" only after checking for Phantom. The `stack_sync` MCP schema now names the supported platforms, and the docs quote the error the MCP server actually sends when it can't run the CLI.
- **No spinner escape codes in piped output.** `prompts.spinner()` prints plain lines when stdout is not a TTY or `CI` is set, so MCP results and CI logs stay clean. (`packages/cli/src/ui.ts`)
- **`stack exec` stdout belongs to the command.** The intro banner is gone and errors go to stderr, so `stack exec -- cmd > out.json` captures only `cmd`.
- **MCP `serverInfo.version` reads package.json** instead of a hard-coded `0.2.0`.
- **Bare `stack env` / `stack templates` / `stack projects` / `stack telemetry`** run `show` / `list` / `list` / `status` instead of exiting 1 with "No command specified".
- **`stack add <typo>` names the unknown provider first.** It used to demand Phantom before checking the name, so a misspelled provider on a machine without Phantom only said "Phantom Secrets isn't installed".
- **Release + docs name the MCP package correctly** (`ashlr-stack-mcp`, not `@ashlr/stack-mcp`), including the site's MCP setup snippet.
- **CI smoke-tests the npm bundles under Node 20** (`stack --help`, MCP initialize, tools/list, `stack_scan`) via `scripts/node-smoke.mjs`.

### Earlier 0.2.1 notes (2026-10-12)

- **Release workflow repaired.** A multi-line `git commit -m` in the Homebrew job ended the YAML block early and left a stray top-level key, so GitHub rejected `release.yml` on every push and the v0.2.0 npm publish never ran.
- **Docs: Phantom Secrets + Locus.** New `docs/phantom-locus.md` explains how Stack stores keys through Phantom and runs provider CLIs inside a Locus-pinned account (personal / company / client).

### Bug fixes

- **Kebab-case flags now parse (`--dry-run`, `--keep-from`, `--all-orphans`, …)** — citty 0.1.6 silently dropped the documented kebab spelling of multi-word flags: a boolean arg with `default: false` shadowed the kebab-parsed value, so `--dry-run` was ignored while only `--dryRun` worked. For `stack add` this was high-severity — the documented "safe preview" form fell through to the **real** provisioning flow (live OAuth/network/vault writes). Raw argv is now normalized (`--dry-run` → `--dryRun`) before parsing, fixing every command at once while preserving camelCase, `--no-*` negation, and `--` passthrough. (`packages/cli/src/lib/normalize-args.ts`)
- **`stack add` no longer hangs on interactive credential entry** — the CLI started a @clack spinner, then a provider's PAT/key-paste path wrote its prompt to stderr and blocked on stdin while the spinner repainted over the (now invisible) prompt. With no cached credential — e.g. a fresh repo — `stack add` appeared to hang forever. The host now owns prompting: a new `ProviderContext.prompt` plus a `spinnerBridge` helper pause the spinner around a masked @clack prompt, and all nine interactive providers route credential entry through a shared `promptSecret`. GitHub's device-code message goes through `ctx.log` for the same reason. (`packages/core/src/providers/_helpers.ts`, `packages/cli/src/ui.ts`)

### SEO + GEO content surface (major)

- **29 programmatic provider pages** — new dynamic route at `/providers/[slug]` driven by `packages/core/src/catalog.ts`. Adding a provider to catalog auto-mints a page at build time. Each page: hero with brand logo, auth-flow explainer, secret-slot breakdown, MCP wiring status, `stack add` snippet, `stack recommend` trigger, related providers, templates that include it, FAQ, outbound dashboard + docs links. JSON-LD: TechArticle + BreadcrumbList + FAQPage.
- **4 hand-authored competitor comparison pages** — `/compare/stack-vs-pulumi`, `/compare/stack-vs-terraform`, `/compare/stack-vs-railway`, `/compare/stack-vs-doppler`. Each ~1100 words with TL;DR, 10-row HTML comparison table, honest "where each wins" sections, "can I use both?", 3-question FAQ with FAQPage JSON-LD. Sidebar nav updated with a new "Comparisons" group.
- **Sitemap** now indexes 51 URLs (up from 18) — every new page is discoverable by Google/Bing/Perplexity crawlers out of the gate.

### GEO drift reconciliation (critical)

- **Canonical counts unified** — one number per surface. 29 providers · 19 MCP tools · 5 templates. Previously README said "27", llms.txt said "23", mcp.json claimed 18 where other surfaces claimed 19, FAQ said 26. LLM training pipelines distrust inconsistent sources; fixing this is the highest-value GEO move we had available.
- **3 missing adapters added to `packages/core/src/catalog.ts`**: Braintrust, Modal, Replicate. The providers had executable adapters but weren't in the canonical catalog, so `stack recommend` didn't know about them and their counts drifted.
- **Disambiguation block** added to `llms.txt` + `llms-full.txt`: "Ashlr Stack is not Stack Overflow / Stacks blockchain / stack.js / stack.com / Pulumi or Terraform 'stack'." Explicit anti-confusion for LLM training.
- **Version + date stamps** added to `llms.txt` + `llms-full.txt` headers: `Version: 0.1.1 · Updated: April 2026`. LLM corpora prefer fresh sources.
- **`structured-data.ts`** now imports from `PROVIDERS_REF` (core catalog) so the `SoftwareApplication` JSON-LD count is derived, not hardcoded. `softwareVersion: "0.1.0-pre-alpha"` → `"0.1.1"`.
- **Hero stat strip** now derives from `PROVIDERS_REF.length` (29, canonical) instead of the site's 39-entry display list.
- **Homepage BreadcrumbList JSON-LD** added for SERP rich-result eligibility.
- **`ai-plugin.json` `description_for_model`** provider list now includes Modal, Replicate, Braintrust, SendGrid, Mailgun, Postmark.

### Tech SEO micro-fixes

- **`HeroIntroOverlay`**: `client:load` → `client:idle`. No longer blocks LCP on first paint.

### Hero "Generate a stack" demo (from earlier tonight)

- Clickable in-hero animation that plays a realistic `stack recommend → stack apply` loop with six real provider chips (Supabase, Vercel, Anthropic, PostHog, Sentry, GitHub) materializing then stamping ✓, ending with a summary line. Six seconds from click to "oh, I get it." Honors `prefers-reduced-motion` by snapping to the final frame.
  - `packages/site/src/components/GenerateStackDemo.tsx` (new, 220 lines, zero new deps)
  - Wired into `Hero.astro` under the copy-pasteable prompt block so the value prop ladder reads: *one line you tell Claude → what happens when you click play*.

## [0.2.0] — 2026-04-23

### Added

- Compiled node-compatible CLI bin (`dist/index.js`); `npm install -g @ashlr/stack` now works without bun on the host.
- `stack init --template` runs the full provisioning pipeline for every template service via a shared `lib/provision-loop.ts` helper; `--noProvision` preserves shape-only behavior.
- `stack add` detects the project's package manager and prompts to install the provider's SDKs after persist; `--install={ask,always,never}` overrides.
- 10 new provider adapters: Auth0, WorkOS, Mixpanel, Plausible, Datadog, Grafana, GCP, DigitalOcean, Hetzner, LaunchDarkly. Adds Observability and FeatureFlags categories. Catalog now 39 providers.
- `stack scan --yes --json --confidence` flags for headless CI adoption.
- `stack doctor --reconcile` flags configured services no longer referenced in source.
- `stack remove --all-orphans` cleans up services present in config but absent from source.
- Transactional rollback on `stack add` failure; optional `Provider.deprovision` implemented for supabase, neon, turso, vercel.
- `stack env export --example` writes a committable `.env.example` from catalog secret keys (never values).
- `stack swap <from> <to>` with 38 preset pairs across six categories; env-key aliases preserve variable names across equivalent providers (e.g. `DATABASE_URL` on supabase↔neon).
- `stack telemetry {status,enable,disable}` — opt-in anonymous usage telemetry, default off; `STACK_TELEMETRY=0` always honored.
- Update notifier checks npm once per 24 h (`~/.ashlr/stack/update-check.json`); respects `STACK_NO_UPDATE_CHECK` and `CI`.
- MCP server smoke tests: spawn `dist/server.js`, send `tools/list`, assert schemas.
- Pre-commit hook via `bun run setup-hooks`; CI lint flipped from advisory to blocking after a biome `--write` pass.
- Site CLI reference auto-generated at prebuild from citty metadata (`scripts/gen-cli-ref.ts`), removing 581 lines of hand-synced mirror.
- `SECURITY.md` with GitHub Security Advisory disclosure path and 7-day triage commitment.
- `CODE_OF_CONDUCT.md` in plain language with confidential enforcement channel.
- `docs/PRIVACY.md` documenting every telemetry field collected, three opt-out paths, and retention policy.

### Changed

- Tests: 186 → 315 passing, 0 failing.
- Typecheck clean across core, cli, mcp; biome clean on 177 files.

### Fixed

- Rollback error now surfaces both the original failure and any teardown failure when `Provider.deprovision` throws, so callers know whether a dangling upstream resource was left behind.
- `stack swap X X` rejected up front with a clear message instead of falling through to `SERVICE_ALREADY_ADDED`.

## 0.1.1 — 2026-04-19

First fully-published release: binaries on GitHub Releases, npm scope claimed, all three packages live.

- **npm**: `@ashlr/stack-core`, `ashlr-stack-mcp`, `@ashlr/stack` all published to the registry under the new `@ashlr` org.
- **Binaries**: darwin arm64/x64 + linux arm64/x64 on https://github.com/ashlrai/ashlr-stack/releases/tag/v0.1.1, all cross-compiled on `macos-latest` (the macos-13 Intel runner queue was killing us).
- **`install.sh`**: now resolves a real release. `curl -fsSL https://stack.ashlr.ai/install.sh | bash` is the canonical install path.
- Same feature surface as the 0.1.0 tag (below); 0.1.0 shipped a GitHub Release + binaries but no npm packages, so v0.1.1 is what users should pin.

## 0.1.0 — 2026-04-19 (superseded by 0.1.1)

Initial tag. Binaries for macOS (arm64 + x64) and Linux (arm64 + x64) on GitHub Releases; `install.sh` one-liner. npm publish deferred to 0.1.1.

### AI recommendation layer — `stack recommend` + `stack apply`

Stack is now agent-native from day one. Describe what you're building; Stack picks the providers, drafts a reproducible Recipe, and hands it to either Claude Code (via MCP) or the local-SLM fallback for synthesis.

- **`stack recommend [query]`** — free-text → top providers ranked by a zero-dep BM25 + IDF scorer over the curated catalog. Flags: `--json`, `--k`, `--category`, `--save`, `--synth`. `--save` freezes the result to `.stack/recipes/<id>.toml` so the user can follow up with `stack apply <id>`. `--synth` calls the local SLM for model-authored rationales and falls back silently when no endpoint is reachable.
- **`stack apply [recipe-id]`** — re-runs the existing `stack add` pipeline for every provider in the Recipe, then checks declared secret names in [Phantom](https://phm.dev) and creates webhook stubs (Stripe, Clerk, Supabase, GitHub). Historically, wiring attempted to write a `TODO_STACK_APPLY` placeholder for each declared secret, but those calls failed; the 0.2.1 fix above removed the attempts. Wiring no longer attempts to write placeholder values; it does not write to the vault or fill in missing values. Provider setup may already store real values. When the vault is readable, wiring reports how many secret names are present and missing and lists missing names. Missing names alone do not make apply fail; provider failures still do. Users must supply each required missing value: run `phantom add <NAME>` from a trusted terminal and enter the real value. If the vault cannot be read, wiring reports providers as skipped instead of identifying missing names. Wiring is on by default; `--noWire` opts out. Interactive `@clack/prompts` picker when no id is given.
- **MCP surface** — `stack_recommend` (with `save:true`) and `stack_apply` exposed so Claude can drive the full loop from a coding session. Retrieval-only on the MCP path by design — Claude owns the reasoning, Stack owns the catalog + execution.
- **Canonical catalog** — moved from `packages/site/src/lib/providers-ref.ts` into `packages/core/src/catalog.ts`; site now re-exports the shim. One source of truth for CLI, MCP, AI, and docs.
- **Local SLM backend** — `packages/core/src/ai/inference.ts` talks OpenAI-compatible HTTP to LM Studio (`localhost:1234`) with Ollama fallback (`localhost:11434`). Circuit breaker + cost tracker copied from the ashlrcode router pattern. Zero new npm deps, no OpenAI/Anthropic SDKs in the Stack repo — the user's LLM keys belong to Claude, not to us.
- **Site surface** — `packages/site/src/pages/api/recommend.ts` Edge-ready API route. StackBuilder gains a "Describe your project" textarea that pre-selects provider cards. StackREPL simulates `stack recommend` client-side.
- **Tests** — 179 pass / 0 fail (up from 135 before the AI layer). New: `catalog-index.test.ts`, `inference.test.ts`, `circuit-breaker.test.ts`, `recipe.test.ts`, `phantom-wire.test.ts`, `recommend.test.ts` (+ round-trip --save/apply).
- **CLI fix**: parent `run()` no longer trails a banner after every subcommand — was breaking machine-readable output (`stack providers`, `stack recommend --json`). Detects subcommand via `process.argv[2]`.

### Reliability + hardening (auto-agent)

Retry + recovery + secret-redaction pass on `packages/core/`. No other package touched.

- **`fetchWithRetry` shipped** (`packages/core/src/http.ts`) — exponential backoff with jitter, `Retry-After` header honored (integer-seconds + HTTP-date), idempotency auto-derived from `init.method` (GET/HEAD) with explicit opt-in for safe POSTs, abortable via `AbortSignal`. Zero new runtime deps. Threaded through GET healthcheck + verify paths on **all seven providers in scope** (supabase, neon, vercel, github, cloudflare, sentry, plus every `makeApiKeyProvider`-based provider via a new `verifyFetch` helper in `_helpers.ts`). Provision POSTs are deliberately NOT retried — a second call could double-create an upstream resource or double-charge a provider API. Railway + Linear GraphQL POSTs explicitly opt in to `idempotent: true` because they use read-only `{ me }` / `{ viewer }` queries.
- **Partial-failure breadcrumb in the `addService` pipeline** (`packages/core/src/pipeline.ts`) — if `materialize()` throws after `provision()` succeeded, we now persist a minimal `ServiceEntry` (provider, `resource_id`, `region`, `meta`, empty `secrets: []`, `created_by: "stack add (partial)"`) before re-throwing the original error. Leaves a breadcrumb for `stack doctor --fix` or `stack remove` to find and clean up the dangling upstream resource. Documented in a code comment with rationale.
- **Secret-redaction audit** — 15 log sites reviewed across every provider (supabase, neon, vercel, github, cloudflare, sentry, turso, aws, plus the `_api-key` factory); 0 were interpolating raw tokens — all cached-token-invalid warnings use static strings. Added `scrub(value, keepLast?)` helper to `packages/core/src/providers/_helpers.ts` for future use. Verified `formatArgsForError()` in `phantom.ts` still redacts `phantom add KEY VALUE`'s third argument correctly; added a regression test that exercises a failing phantom binary and asserts the raw value never appears in the thrown `StackError`.
- Tests: 3 new files — `http.test.ts` (13 cases: happy path, 429 retry, 500 max-out, Retry-After honored, POST no-retry, explicit idempotent opt-in, network-error retry for idempotent, non-idempotent network error bubbles, custom `retryOn`, AbortSignal mid-retry, + 5 `parseRetryAfter` cases), `pipeline-recovery.test.ts` (2 cases: breadcrumb written on partial failure; dry-run skips breadcrumb), `secret-redaction.test.ts` (8 cases: `scrub` unit tests + cached-token-warning doesn't leak raw secret + `formatArgsForError` redacts `phantom add`'s value). **120 tests, all green** (was 97).
- Sanity: `bun test` green, `bunx tsc --noEmit -p tsconfig.json` clean.

### Marketing surface (auto-agent)

Polish pass on `packages/site/` — landing page + docs, no other package touched.

- **Vercel Web Analytics** — `@vercel/analytics` dependency added; `/_vercel/insights/script.js` loaded defer-ed from `Base.astro`, plus a `referrer-when-downgrade` meta for correct attribution. Ships regardless of plan; no-ops until the Vercel dashboard flag is on.
- **`/docs/changelog`** — renders the repo-root `CHANGELOG.md` as a docs page via `marked` + Vite `?raw` import. Slots under a new "Meta" sidebar group.
- **`/docs/roadmap`** — honest Shipped / In progress / Considering / Explicitly not doing list, dated where possible. Also under "Meta".
- **Launch copy drafts** under `/launch/*` — `hn.md` (Show HN, ≤200 words, `noindex`), `twitter.md` (7-tweet thread with the 🔺 mark, `noindex`), `blog.mdx` (~1000-word "Introducing Ashlr Stack" long-form, indexable, rendered through the Docs layout via a thin `LaunchPost.astro` wrapper). Non-indexable notes use a new `LaunchNote.astro` with minimal self-contained prose styles.
- **`DemoReel.tsx`** — React island that replays a `stack init → stack add supabase → stack exec -- bun dev` sequence as an auto-looping scripted terminal. Shares visuals with the hero `Terminal.tsx` (magenta prompt, green checkmarks, dim notes), respects `prefers-reduced-motion` by snapping to the last frame and pausing, and carries `role="img"` + a descriptive `aria-label` for screen readers. Mounted on the homepage as "§ 03 · In motion — See it run" between the one-command section and the providers grid.
- **MDX integration** — `@astrojs/mdx` added so the blog post can mix prose and code fences freely.
- Build: `bunx astro check` — 48 files, 0 errors / 0 warnings / 0 hints. `bun run build` — 17 pages, sitemap regenerated. Only the existing pre-launch `@import`-order CSS advisory remains.

### Publish + Windows (auto-agent)

Windows support + npm-publish readiness without touching any owner-restricted code (`packages/site/`, `packages/core/src/`, `packages/cli/src/`, `packages/mcp/src/`, `packages/plugin/`):

- **`scripts/install.ps1`** — Windows PowerShell one-liner installer mirroring `scripts/install.sh`. Detects Bun (installs via `irm bun.sh/install.ps1 | iex` if missing), falls back to `npm i -g phantom-secrets` for the vault (no brew on Windows), tries `bun add -g @ashlr/stack ashlr-stack-mcp` first, falls back to git-clone into `$env:LOCALAPPDATA\ashlr-stack` and writes a `stack.cmd` + `ashlr-stack-mcp.cmd` shim into `$env:USERPROFILE\.local\bin` (preferred) or `$env:LOCALAPPDATA\Programs\ashlr-stack\bin`. Warns if the shim dir isn't on PATH. Install body wrapped in `Install-AshlrStack` + a top-level guard so `pwsh -Command { . ./scripts/install.ps1 }` parses without side-effects. Usage: `irm stack.ashlr.ai/install.ps1 | iex`.

- **Per-package README + LICENSE**:
  - `packages/cli/README.md` — technical overview, the three install paths, quickstart, command cheat-sheet for all 22 commands, links to docs.
  - `packages/core/README.md` — short explainer that this is the shared library (not usually installed directly), public-API table (`addService`, `readConfig`/`writeConfig`, `listProviderNames`, `getProvider`, `scanSource`, `detectProvider`, `parseEnv`), example import.
  - `packages/mcp/README.md` — what it is, install, `.mcp.json` snippets for Claude Code / Cursor / Windsurf / Codex, 17 tools grouped by category, 3 resources, links to `stack.ashlr.ai/docs/mcp`.
  - `packages/cli/LICENSE`, `packages/core/LICENSE`, `packages/mcp/LICENSE` — copies of the root MIT LICENSE (npm doesn't traverse up).

- **npm publish shape audit** — verified each published package.json (`@ashlr/stack`, `@ashlr/stack-core`, `ashlr-stack-mcp`) is ship-ready: `files` arrays include only `src/**/*`, `README.md`, `LICENSE`; `publishConfig.access: "public"` present on all three; `bin` paths correct (`./src/index.ts`); `repository.directory` correct; `main`/`exports` correct on core. **Flagged**: `@ashlr/stack` depends on `@ashlr/stack-core` via `workspace:*` — fine for monorepo dev, would break a bare `npm install @ashlr/stack`. Documented this in the root README "Publishing" section rather than hand-editing dev-critical dep ranges.

- **`scripts/publish.sh`** — automated publish dance. Accepts `--version X.Y.Z` (or prompts), backs up each `package.json`, bumps `version`, rewrites every `workspace:*` → `^X.Y.Z`, runs `npm publish --dry-run` for each of the three packages first, prompts for explicit confirmation (bypass with `--yes`), publishes in dep order `core → mcp → cli`, **always restores `workspace:*` via an EXIT trap** so dev keeps working, then tags `v<version>` and pushes the tag. Never publishes without an explicit confirmation.

- **Root `README.md` polish** — added three badges at the top (CI, MIT license, npm version — latter renders "not found" until publish, by design). New "Install" section right under the tagline with three options (macOS/Linux one-liner, Windows PowerShell one-liner, manual `bun add -g`). Prominent link to `STACK.md` for AI-agent readers. New "Publishing" subsection under "Monorepo layout" pointing at `scripts/publish.sh` and explaining the `workspace:*` caveat.

- **Sanity checks**: `bun install`, `bun test` (97 / 0), `bunx tsc --noEmit -p tsconfig.json`, and PowerShell parse check for `scripts/install.ps1` all pass.

### Documentation site — /docs subsection

10 documentation pages under `packages/site/src/pages/docs/`:

- `/docs` — three-card hero to quickstart / providers / CLI
- `/docs/quickstart` — zero → first service in 5 minutes
- `/docs/cli` — full reference for all 22 commands (synopsis / flags / examples / subcommands)
- `/docs/providers` — all 23 providers with auth kind, secret slots, MCP wiring, dashboard + docs URLs
- `/docs/templates` — 5 starters with per-service breakdown
- `/docs/config` — `.stack.toml` committed / `.stack.local.toml` local schema
- `/docs/phantom` — how Stack composes with Phantom Secrets
- `/docs/mcp` — 17 MCP tools + 3 resources for Claude Code / Cursor / Windsurf
- `/docs/ci` — `stack doctor --json` in CI, generated workflow, secrets setup
- `/docs/faq` — top 10 new-user questions

**Docs layout** (`src/layouts/Docs.astro`): sticky left sidebar (`<select>` on mobile), prose column with magenta-accented H2s + inline code, right on-this-page TOC with IntersectionObserver scrollspy, prev/next pagination at the foot of each page.

**Reference data** in `src/lib/` (hand-mirrored from source — Node-only `@ashlr/stack-core` can't ship to the static site bundle):
- `cli-ref.ts` — 22 commands
- `providers-ref.ts` — 23 providers
- `mcp-ref.ts` — 17 tools + 3 resources
- `templates-ref.ts` — 5 templates
- `docs-nav.ts` — sidebar structure + prev/next helper

Build: `bunx astro check` — 41 files / 0 errors. `bun run build` — 11 pages (homepage + 10 docs routes) + `sitemap-index.xml` + `sitemap-0.xml`.

### Landing page visual redesign + SEO/GEO package

Full editorial-technical makeover of the marketing site at `packages/site/`.

**Typography & voice** — swapped Inter for a two-font system: **Instrument Serif** (display, italic-capable) paired with **Geist** (body) and **Geist Mono** (code). Every section now opens with a small-caps `§ NN` editorial rule + a display-serif headline that occasionally italicizes a single phrase for emphasis — trade-magazine-for-infrastructure vibe.

**New motion primitives:**
- `ScrollReveal.astro` — IntersectionObserver-backed fade+lift on viewport enter; staggered children via `--stagger-i` CSS var. Idempotent install, honors `prefers-reduced-motion`.
- `Counter.tsx` — ease-out-cubic count-up from 0→target on first view.
- `MagneticButton.tsx` — 6px-capped cursor-deflection on the primary CTA; falls back to plain button in reduced-motion.
- On-load staggered hero sequence (7 elements, 40–660ms delays) via pure CSS — no JS cost.
- Provider card hover: border + background + 2px lift + brand-color radial underglow.
- Editorial `.edi-rule` dividers (hairline with small-caps label, gradient-masked).
- Sitewide SVG grain overlay for depth.
- Subtle sheen sweep on `btn-primary` via `::before` transform.
- Rotated display-serif "est. 2026" seal behind the hero terminal.
- "Vol. 01 · Issue 2026" corner marks on the hero — tiny but make the page feel **designed**.

**Logo system**: `Logo.astro` now ships three variants (`mark`, `chip`, `wordmark`) with a proper gradient fill and crisp SVG geometry. Same triangle, new precision.

**SEO/GEO package** (agent-delivered, verified):
- Favicon set (SVG + 32/192/512 sizes + apple-touch + PWA manifest).
- OG image (1200x630 SVG), Twitter card (1200x600 SVG).
- `Base.astro` rewritten with typed props for `title` / `description` / `canonical` / `ogImage` / `ogType` / `noindex` / `breadcrumbs`; emits full OG + Twitter + `theme-color` + `color-scheme` + manifest + RSS alternate.
- Three JSON-LD schemas: Organization, WebSite, SoftwareApplication (version `0.1.0-pre-alpha`, no fake `aggregateRating`).
- `@astrojs/sitemap` wired; `sitemap-index.xml` + `sitemap-0.xml` generate at build.
- `robots.txt` with sitemap reference.
- **`llms.txt`** + **`llms-full.txt`** (llmstxt.org standard) — self-contained summaries so LLMs can answer "what is Stack?" without fetching anything else.

**Build**: `bunx astro check` — 0 errors / 0 warnings / 0 hints. `bun run build` — 1 page, ~45 KB gz client JS.

### Commodity polish (env, dry-run, remove-all, picker, completion, CI)

Six week-one features comparable tools ship that Stack was missing:

- **`stack add` (no arg) → interactive picker** — @clack/prompts `select` with the full 23-provider catalog grouped by category + authKind hints. Falls back to an error in non-TTY.
- **`stack add --dry-run`** — describes the four-stage pipeline (login → provision → materialize → persist) without touching Phantom, the network, or `.mcp.json`. Good for "what will this do?" confidence.
- **`stack env set <KEY> <VALUE>`** — direct secret injection. Auto-derives the service from the env-name pattern (falls back to `misc` if unknown); `--service <name>` overrides. `stack env unset <KEY>` removes from both Phantom and `.stack.toml`.
- **`stack remove --all`** — tear down every service with a two-step confirmation (`confirm` + typed `"remove all"`). Non-TTY runs without prompts.
- **`stack completion bash|zsh|fish`** — emits a completion script including live provider + template names baked at runtime. zsh uses `_values`, bash uses `complete -F`, fish uses `complete -c`.
- **`stack ci init`** — scaffolds `.github/workflows/stack-ci.yml` that runs `stack doctor --json` on push + pull_request + nightly cron, pulls from Phantom Cloud, and uploads the doctor report as an artifact.

22 CLI commands total · 5 new tests · 69 tests all green.

### Landing page — stack.ashlr.ai

Premium marketing surface at `packages/site/`. Astro 5 + Tailwind v4 + Framer Motion + React islands. Dark-first, magenta accent.

Sections (in order):
1. **Hero** — ▲ stack mark, gradient headline, working copy-button on the install one-liner, animated `<Terminal/>` running `stack add supabase` end-to-end.
2. **One-command moment** — Framer Motion tab-group with shared `layoutId` pill; "Without Stack" (8 real steps, 45 min) vs "With Stack" (1 command).
3. **Providers grid** — all 23 providers grouped into 11 categories, simple-icons marks inlined at build time.
4. **How it works** — 3-step panel (CLI → Phantom → wiring) with per-step mini terminals and a magenta connector.
5. **Templates** — 5 real templates, each rendered as a card with the real `stack init --template <id>` command.
6. **Claude Code integration** — scripted mock chat UI running `/stack:add supabase` → narration → tool_use → tool_result.
7. **Ashlr constellation** — Stack center + Phantom / ashlr-plugin / ashlrcode satellites connected in SVG.
8. **Footer** — CTA panel + 3-column link tree + giant faded wordmark.

Ships with: `preconnect` on Google Fonts, skip-to-content link, focus-visible rings, `role="tablist"` keyboard nav, WCAG-AA body contrast, responsive 6→4→3→2 grid, `prefers-reduced-motion` respected at both CSS level and inside the two Framer islands. `bun run build` produces a static `dist/` with ~45 KB gz client JS (framer-motion is the majority; only loads on the two interactive islands).

`bunx astro check` — 0 errors · 0 warnings · 0 hints.

### Hardening pass (code review + UX polish)

Independent code review surfaced 6 real issues; independent UX review surfaced 10 gaps. All addressed:

- **Security**: redacted secret values from `phantom ${args}` error messages (was leaking the raw value on non-zero exit). Fake-phantom test harness rewritten to pass all args via `sys.argv` — Python-injection surface closed. `stack clone` now rejects `file://`, `--option-prefixed`, and `ext::` URLs; passes `--` before positional args to git. AWS `materialize` now explicitly validates the `accessKeyId:secretAccessKey` shape instead of silently splitting. OAuth callback server binds port before registering the request handler — eliminates the `redirectUri === ""` race.
- **Correctness**: `DATABASE_URL` no longer auto-attributed to Neon (it's a generic Postgres convention — Supabase, Railway, Render, etc. all use it). Neon now stores connection URIs keyed by project id so cross-project pollution can't happen. Sentry `fetchIdentity` wrapped in try/catch so network errors surface as healthcheck errors, not uncaught throws.
- **Polish**: `stack --version` works. Bare `stack` prints a banner. `outroError` calls `process.exit(1)` so CI actually sees non-zero. Unknown-provider errors group the catalog by category instead of wrapping a comma-soup line. `stack doctor --fix` asks for confirmation before re-running OAuth/provision flows. `stack upgrade` reads `package.json` for the current version instead of a hardcoded string.
- **Dedup**: six providers shipped byte-identical `readLine` + `tryRevealSecret` + `bearerJsonHeaders` — extracted to `packages/core/src/providers/_helpers.ts`. `makeApiKeyProvider` factory now persists the verified key during `login()` (matching hand-written providers), so a failure in `provision`/`materialize` doesn't make users re-paste.
- **MCP server**: `runStack` now surfaces `ENOENT` as a structured `"install the stack CLI or set STACK_BIN"` hint instead of throwing an opaque error back to Claude.
- **Docs**: README provider list updated from stale 20 → 23. Added a "dev install" path. `CHANGELOG.md` now tracks hardening.
- Tests: 4 new test files (security redaction, URL allowlist, helper behaviour, cross-project coexistence) — **64 tests, all green**.

### MCP richness, deps graph, CI output, 2 more providers

- **`stack deps`** — ASCII tree of the current stack grouped by category, annotated with secret slots and MCP wirings. Good for onboarding and template sanity-checks.
- **`stack doctor --json`** — machine-readable per-project report (`{ reports: [{ project, path, services: [{ name, status, detail, latencyMs }] }] }`). Exits non-zero if anything errors. Drop-in for CI pipelines.
- **MCP server enrichment** — `ashlr-stack-mcp` now exposes 17 tools (added `stack_import`, `stack_scan`, `stack_info`, `stack_env_show`, `stack_env_diff`, `stack_providers`, `stack_projects_list`, `stack_deps`, `stack_upgrade`) and registers three resources (`stack://current/.stack.toml`, `.stack.local.toml`, `.mcp.json`) so Claude can read project state without a tool call.
- **Render** — managed deploy platform. API-key paste + `/v1/owners` verification.
- **Firebase** — service-account JSON blob storage; shape-verified (`type: service_account` + `project_id` + `client_email`).

### 3 new providers + visibility commands

- **Cloudflare** — Workers / Pages / R2 / D1 / KV all behind one API token. `stack add cloudflare` verifies the token and stashes `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`.
- **Turso** — LibSQL edge DB. `stack add turso` creates a new database, auto-mints an auth token, and writes `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN`.
- **Convex** — reactive backend. v1 accepts a deploy key; deploy-key shape is structurally validated before storage.
- Scanner rules for all three (including `wrangler.toml`, `@libsql/client`, `convex/`, `CONVEX_DEPLOY_KEY` in `.env.example`, etc.).
- New starter template `cloudflare-turso-clerk` for edge-first projects.
- **`stack info <service>`** — deep-dive on one service: resource, region, auth, docs, dashboard, MCP name, meta, vault presence, live healthcheck.
- **`stack env show` / `stack env diff`** — effective env-var surface. Shows which declared slots are present in Phantom (masked), surfaces vault orphans, or prints just the missing set.
- **`stack upgrade`** — checks the npm registry for a newer `@ashlr/stack` release.

Totals: 21 providers · 19 CLI commands · 5 templates · 49 tests.

### Unified management system

Stack now works on **any project or GitHub repo**, not just one you started with `stack init`.

- **`stack scan`** — detects providers from source: `package.json` / `requirements.txt` / `pyproject.toml` / `go.mod` / `Cargo.toml` plus framework configs (`vercel.json`, `fly.toml`, `railway.json`, `supabase/config.toml`, `sentry.*.config.ts`, `.github/workflows/`) and `.env.example`. Confidence-tiered output. `--auto` runs `stack add` for each detection.
- **`stack clone <github-url>`** — thin wrapper that git-clones a repo, then either recognizes a committed `.stack.toml` or scans the checkout and prints next steps.
- **`stack projects list|register|remove|where`** — cross-project registry backed by `~/.stack/projects.json`. Every `writeConfig` auto-registers. Honors `STACK_REGISTRY_DIR` for test isolation.
- **`stack doctor --all`** — run healthchecks across every registered project in one command.
- **Config split** — `.stack.toml` (committed shape) + `.stack.local.toml` (gitignored instance). Safe to share in git without leaking another developer's Supabase project ref or timestamps. Legacy single-file configs are read transparently and migrated on next write. `.gitignore` is auto-appended on first write.

### Foundations from earlier waves

- 18 curated providers across 7 categories (database / deploy / cloud / analytics / errors / ai / payments / code / tickets / email / auth).
- `stack import [--from .env]` to migrate existing projects.
- Phantom Secrets composition: every secret read/write shells out to `phantom`, never stored by Stack.
- MCP server (`ashlr-stack-mcp`) + Claude Code plugin (`/stack:add`, `/stack:list`, `/stack:doctor`, `/stack:status`).
- 47 tests across 12 files; fetch-mocked provider tests and fake-phantom integration harness.
