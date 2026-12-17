# Contributing to Ashlr Stack

Humans and coding agents follow the same workflow. Read [AGENTS.md](AGENTS.md) and the [repository guide](STACK.md) before making changes. Everyone follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Set up

Fork [ashlrai/ashlr-stack](https://github.com/ashlrai/ashlr-stack), clone your fork, and create a branch. From the clone, run the same setup on macOS, Linux, or Windows with Git and Node.js 20 or newer installed.

```bash
node scripts/setup.mjs
```

Setup reuses an existing Bun binary (including `~/.bun/bin`) or installs Bun if needed, installs dependencies from the frozen lockfile, and smoke-tests the source CLI. Run it again in each new worktree. CI Gate uses Bun 1.4.4. If Bun is already installed, use that version to reproduce the gate. Optionally run `bun run setup-hooks` once per clone to wire the `.githooks/pre-commit` Biome lint hook.

## Dev loop

Run these from the repository root after setup. Use Bash, or Git Bash on Windows, for the temporary-home test command.

```bash
bun packages/cli/src/index.ts providers --json
bun run typecheck
bun run lint
test_home=$(mktemp -d)
HOME="$test_home" USERPROFILE="$test_home" bun test
rm -rf "$test_home"
```

To narrow the run, append the affected test file or directory to `bun test`, or run `bash scripts/fast-check.sh [base]` (`powershell -File scripts/fast-check.ps1 [base]` on Windows; defaults to `origin/main`, pass `upstream/main` in a fork) to typecheck and run isolated-home tests for changed packages including uncommitted edits. The `node:test` script tests (`bun run fresh:test`, `bun run check:crypto`, `node --test scripts/pkg-module-type.node-tests.mjs`) run under Node rather than `bun test`. For committed changes, [the affected-test selector](scripts/affected-tests.md) lists test targets against the base you pass it. Docs-only changes can still affect tests that read those files: run `bun run fresh:check`, `scripts/docs-freshness.test.ts`, `packages/site/tests/link-check.test.ts`, and any tests that reference the changed docs. For README quickstart changes, also run `packages/cli/src/__tests__/first-run-readme.test.ts`.

MCP integration tests use the built CLI and server. After changing either package, rebuild both before running those tests.

```bash
bun run --cwd packages/cli build
bun run --cwd packages/mcp build
```

## Contribute with an agent

1. Pick a [good first issue](https://github.com/ashlrai/ashlr-stack/labels/good%20first%20issue) or see [SUPPORT.md](SUPPORT.md) for bug reports, feature or provider requests, and questions.
2. Use the [dev loop](#dev-loop) and [local gate commands](#run-the-gate-locally). Include tests for the behavior you change.
3. Run `bun run fresh:sync` and `bun run fresh:check` after editing a version, manifest, changelog, CLI command, MCP tool, or provider. [The repository guide](STACK.md#typical-tasks) lists the additional files for new commands and tools.
4. Record user-visible changes under `## Unreleased` in `CHANGELOG.md` and mirror it byte for byte to `packages/site/src/data/CHANGELOG.md` with `bun run --cwd packages/site sync-content`. See [the changelog guide](docs/changelog-format.md).
5. Push your branch to your fork and open a PR against `ashlrai/ashlr-stack:main`. Use the PR template to describe the change and the checks you ran.

GitHub may hold workflow runs from first-time contributors until a maintainer approves them. A maintainer or fleet agent enables auto-merge for fork PRs. The merge queue reruns CI Gate on the latest `main` before squash-merging.

### What CI requires

**CI Gate** requires workspace typechecking, the Tier-1 security tests, `check:crypto`, Gitleaks, and the secret-shape scan. The full Bun matrix, site build, and lint run daily and on normal manual dispatches. Additional OS checks report separately when the paths and event warrant them. [STACK.md](STACK.md#commands-the-ci-expects-to-pass) lists the full suite.

### Run the gate locally

Run these from the repository root. The test command below uses a temporary home.

```bash
bun run typecheck
test_home=$(mktemp -d)
HOME="$test_home" USERPROFILE="$test_home" bun test packages/core/src/__tests__/security.test.ts packages/core/src/__tests__/secret-redaction.test.ts
HOME="$test_home" USERPROFILE="$test_home" bun run check:crypto
rm -rf "$test_home"
```

Use the current upstream `main` for the committed diff. In a fork, add the upstream remote once and fetch its main branch.

```bash
git remote add upstream https://github.com/ashlrai/ashlr-stack.git
git fetch upstream main
```

With Perl and Gitleaks 8.30.0 installed, run the scans from Bash. In a direct clone, fetch `origin` and use `origin/main` instead of `upstream/main`.

```bash
set -o pipefail
git diff --no-color --no-ext-diff --no-textconv --text upstream/main...HEAD |
  perl .github/tests/secret-shape/scrub.pl --check --allow-fixtures
gitleaks git . --log-opts="upstream/main..HEAD" --redact --no-banner
```

Use Phantom Secrets placeholders in examples and fixtures. The secret-shape scan allows marked test fixtures and blocks private keys. CI removes custom Gitleaks config and ignore files before running its scan.

## Adding a provider

Step-by-step guide with every file to touch: [docs/adding-a-provider.md](./docs/adding-a-provider.md).

Every curated provider implements `Provider` (`packages/core/src/providers/_base.ts`):

- `login(ctx)` — obtain and verify the adapter's auth inputs. Use `_api-key.ts`'s `makeApiKeyProvider` factory for its supported supplied-input flows, or `runPkceFlow` in `packages/core/src/oauth.ts` for an implemented OAuth path. Auth0 currently checks a domain's discovery response rather than authenticating an account.
- `provision(ctx, auth, opts)` — either create a new upstream resource or attach via `opts.existingResourceId`.
- `materialize(ctx, resource, auth)` — return `{ secrets, mcp?, urls? }`. The pipeline handles values in memory and attempts persistence through Phantom; failures can leave partial state.
- `healthcheck?(ctx, entry)` — optional ping; surfaced by `stack doctor`.
- `dashboardUrl?(entry)` — optional; wired into `stack open`.
- `deprovision?(ctx, auth, resourceId)` — optional; lets `stack add` attempt cleanup of a resource it created when a later step fails (implemented for Supabase, Neon, Turso, and Vercel). Attached resources do not acquire deletion authority; failed or unconfirmed cleanup must stay explicit.

Then register it in `packages/core/src/providers/index.ts` and `packages/core/src/catalog.ts`, add detection rules to `detect.ts` and `detect-source.ts`, add a row to `docs/provider-auth-matrix.md` and bump its header count. Test it (an API-key provider adds a spec to `SPECS` in `api-key-providers.test.ts`; any other kind gets its own fetch-mocked `<name>-provider.test.ts`), and add its landing-page entry in `packages/site/src/lib/providers.ts`. Other provider counts are generated: run `bun run fresh:sync`, `bun run --cwd packages/site gen:cli-ref` and the site build rather than editing them by hand. The [guide](./docs/adding-a-provider.md) has each step.

## Coding principles

- **Compose, don't duplicate.** Shell out to Phantom for every secret read/write. Never build a second vault.
- **No hard dependencies on @clack in core.** The CLI is the only package allowed to touch the prompts library.
- **Define meaningful checks.** `healthcheck` is optional; describe what it verifies and what remains unchecked. A passing limited probe is not full account or application acceptance.
- **Use named credential slots.** Canonical service entries reference dedicated secret names. Freeform metadata, overrides and manually edited config are not a general secret-redaction boundary.

## Scope

What Stack v1 is not:

- A secrets manager (that's Phantom).
- A deployment platform (that's Railway/Vercel/Fly).
- A token-efficiency layer (that's ashlr-plugin).
- An identity plane that picks which account a session acts as (that's Locus; `stack exec --as` defers to it).

Stack is the orchestration layer that stitches those together for the common "spin up a new project" flow.
