# Scan an existing project

`stack scan` looks for evidence of supported providers in a project directory.
The default is a read-only report; a detection is a heuristic, not proof that a
service is configured or working. The rules are defined in
[`detect-source.ts`](../packages/core/src/detect-source.ts).

```bash
stack scan                                  # current directory, human report
stack scan --path ./apps/api --confidence low
stack scan --path ./apps/api --json         # machine-readable report
stack scan --auto                           # ask before adding each detection
stack scan --yes                            # add high-confidence detections without prompts
```

`--path` accepts a relative or absolute directory path and defaults to `.`.
Relative paths are resolved from the shell's working directory, not from the
repository root. Scanning is per directory, not recursive: in a monorepo, point
`--path` at each nested project separately. A bare scan also works without a
terminal.

## Inputs and confidence

The scanner checks these paths relative to the selected directory:

| Input | Evidence checked |
| --- | --- |
| `package.json` | Recognized names in `dependencies` and `devDependencies`. |
| `requirements.txt`, `pyproject.toml` | Recognized Python package names. The `pyproject.toml` check is text matching and covers a smaller set than `requirements.txt`. |
| `go.mod`, `Cargo.toml` | Recognized Go module paths and Rust crate names. |
| Provider configuration | `vercel.json`, `.vercel`, `fly.toml`, `railway.json`, `railway.toml`, `supabase/config.toml`, `sentry.properties`, `sentry.client.config.ts` / `.js`, `sentry.server.config.ts` / `.js`, `amplify.yml`, `wrangler.toml` / `.jsonc` / `.json`, `convex/`, `convex.config.ts`, `firebase.json`, `.firebaserc`, and `render.yaml`. These are presence checks. |
| `.github/workflows` | The path itself is a medium signal; a `.yml` or `.yaml` entry is a high signal. |
| `.env.example`, `.env.sample`, `.env.template` | Recognized variable names are medium signals; their values are not reported. |

Only recognized names and paths count. Source code, arbitrary files, lockfiles,
and actual `.env` files are not scanned. A missing `package.json` or other
input file is fine; an empty directory succeeds with no hits.

`--confidence` sets the minimum tier: `low`, `medium`, or `high` (case
insensitive). The default is `medium`, or `high` with `--yes`, including when
combined with `--json`. A provider with multiple signals is reported once at
its highest signal confidence. The human report shows up to three evidence
strings per provider and suggests `stack add` commands; JSON includes all of
them.

## JSON output

`--json` writes an object with a `hits` array to stdout and exits 0. Each hit
has `provider`, `confidence` (`low`, `medium` or `high`) and `sources` (evidence
strings). JSON mode never prompts, adds or writes `.stack.toml`, even when
combined with `--auto` or `--yes`.

In an empty directory, or one with a `package.json` containing `{}`,
`stack scan --json` prints:

```json
{
  "hits": []
}
```

An empty list means no recognized signals met the threshold; it does not prove
there are no weaker signals. Try `--confidence low` to include them. The human
report says `No providers detected` and suggests the same.

For a directory containing this `package.json` and an empty `vercel.json`:

```json
{
  "dependencies": {
    "@supabase/supabase-js": "^2.45.0",
    "@vercel/analytics": "^1.0.0"
  }
}
```

`stack scan --json` prints:

```json
{
  "hits": [
    {
      "provider": "supabase",
      "confidence": "high",
      "sources": [
        "package.json:@supabase/supabase-js"
      ]
    },
    {
      "provider": "vercel",
      "confidence": "high",
      "sources": [
        "package.json:@vercel/analytics",
        "vercel.json"
      ]
    }
  ]
}
```

Vercel's configuration file raises its confidence to high even though its
analytics dependency is a medium signal.

## Adding providers

With qualifying results, `--auto` runs the Phantom preflight, seeds
`.stack.toml` if needed, and asks before adding each registered provider;
`--yes` implies `--auto` and adds without prompting. Providers already in the
stack are skipped. An empty result returns before Phantom preflight and does
not create `.stack.toml`, including with `--yes`. Review the report and
confidence before using these modes, since adding can provision or configure
services.

## Errors

Every error below exits 1 before any result is reported, so a partial scan is
never mistaken for a complete one. In `--json` mode the message is plain text on
stderr and stdout is empty. If both the confidence and the path are invalid,
the confidence error is reported first.

**Unknown confidence.** Retry with `low`, `medium` or `high`:

```text
Unknown confidence "hgih". Use one of: low, medium, high, for example `stack scan --confidence medium`.
```

**Missing path.** Check your working directory and spelling (`pwd`,
`ls -ld ./apps/api`). The scan does not create a missing path:

```text
Path "./apps/api" does not exist. Check the spelling, or run `stack scan` from your project root.
```

**Path is a file.** Pass the project directory, not its `package.json`:

```text
Path "./apps/api/package.json" is a file, not a directory. Pass the project folder instead, for example `stack scan --path ./apps/api`.
```

**Malformed `package.json`.** The path in the message is derived from `--path`.
Fix the JSON syntax (for example, a trailing comma or a missing brace) and
rerun. The CLI checks JSON syntax only, not the full manifest schema or the
syntax of the other scanned files:

```text
Invalid JSON in dependency manifest "package.json". Fix it and retry the scan.
```

**Unreadable `package.json`.** The text after the colon names the cause and the
fix; for a permission error it reads `permission denied` and suggests a
`chmod u+r` command. Make `package.json` a readable regular file, then retry:

```text
Cannot read dependency manifest "package.json": it is a directory, not a file. Remove or rename it, then retry.
```

**`--auto` without a terminal.** Use `--json` for a read-only report, or `--yes`
only when you intend to add qualifying providers without prompts:

```text
stack scan --auto asks before each add and there is no terminal. Use --yes to add high-confidence hits headlessly, or --json for the report.
```
