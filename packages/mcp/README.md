# ashlr-stack-mcp

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-ashlrai-ashlr-stack-8329159d/badge.svg)](https://www.tensorblock.co/mcp/servers/github-ashlrai-ashlr-stack-8329159d)

> MCP server for [Ashlr Stack](https://stack.ashlr.ai). Exposes 19 tools and up to 3 resources for inspecting and configuring supported services from MCP clients.

## What it does

`stack` is a CLI. `ashlr-stack-mcp` is the same capabilities as MCP tools so your coding agent can drive Stack directly. An agent can request `stack_add` for a supported provider; authentication, resource setup and configuration changes depend on the adapter and authorization. Inspect the result and any changes.

## Install

One-liner. It installs `stack`, plus `ashlr-stack-mcp` when it installs from npm or from source; when it installs the prebuilt `stack` binary from GitHub Releases, it prints how to add the MCP server (`npm i -g ashlr-stack-mcp`, or `npx -y ashlr-stack-mcp`):

```bash
# macOS / Linux
curl -fsSL stack.ashlr.ai/install.sh | bash

# Windows (PowerShell)
irm https://stack.ashlr.ai/install.ps1 | iex
```

Or manually from the registry:

```bash
bun add -g ashlr-stack-mcp @ashlr/stack
# or
npm i -g ashlr-stack-mcp @ashlr/stack
```

Every tool runs the `stack` CLI. The server resolves it in this order: the executable specified by `STACK_BIN`, the installed `@ashlr/stack` dependency's bin, then `stack` on PATH. If none is available, the server can still start and list tools, but calls fail with a CLI error. The npm CLI and MCP packages in this release declare Node.js >= 20 and use Node entrypoints. Check your installed package manifests; source development uses Bun.

## Run from a local clone

Install Bun and Node.js 20 or later, then install the workspace dependencies and build the CLI from the repository root:

```bash
bun install --frozen-lockfile
(cd packages/cli && bun run build)
```

The source server runs with Bun; the CLI build provides the workspace dependency's `dist/index.js`. Start the server from the project you want it to inspect, replacing the paths with absolute paths on your machine:

```bash
cd /absolute/path/to/my-project
bun run /absolute/path/to/ashlr-stack/packages/mcp/src/server.ts
```

The server speaks MCP over stdin and stdout, so connect it to an MCP client rather than expecting an interactive prompt. Keep stdout reserved for the protocol. Provider operations may need Phantom and provider credentials configured separately.

## Wire it into your agent

Drop this into your project's `.mcp.json` (Claude Code, Cursor and Windsurf read this shape; Codex uses `codex mcp add ashlr-stack -- ashlr-stack-mcp`, which writes `~/.codex/config.toml`):

```json
{
  "mcpServers": {
    "ashlr-stack": {
      "command": "ashlr-stack-mcp"
    }
  }
}
```

For a local clone, after the installation and CLI build above, point the client at the source entry directly (with `bun` available on its PATH):

```json
{
  "mcpServers": {
    "ashlr-stack": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/ashlr-stack/packages/mcp/src/server.ts"]
    }
  }
}
```

The client chooses the server's working directory; the absolute entry path does not set it. Configure the client to start the server in your project if supported, or pass `cwd` to project-scoped tool calls as described below.

## Targeting a project (`cwd`)

Every tool runs `stack` in the server's working directory by default. When your client starts the server outside the project (Claude Desktop, a global Cursor or Windsurf config), pass the project's absolute path to a project-scoped tool:

```json
{ "name": "stack_list", "arguments": { "json": true, "cwd": "/home/me/code/my-app" } }
```

`cwd` is accepted by the project-scoped tools, the ones that read or write `.stack.toml` or other project files: `stack_init`, `stack_import`, `stack_scan`, `stack_add`, `stack_remove`, `stack_list`, `stack_info`, `stack_status`, `stack_env_show`, `stack_env_diff`, `stack_doctor`, `stack_sync`, `stack_deps`, `stack_recommend` and `stack_apply`. It must be an absolute path to an existing directory; it is resolved with realpath, and a relative path, a missing path or a file returns an `isError` result without running anything. It grants nothing beyond what the server's own working directory already does. The global tools (`stack_providers`, `stack_projects_list`, `stack_templates_list`, `stack_upgrade`) refuse `cwd` instead of ignoring it. There is no environment-variable default; start the server in the project or pass `cwd`.

## Tools (19)

Provisioning: `stack_init`, `stack_add`, `stack_remove`, `stack_import`, `stack_scan`.

Inspection: `stack_list`, `stack_info`, `stack_status`, `stack_providers`, `stack_templates_list`, `stack_deps`, `stack_doctor`.

Env: `stack_env_show`, `stack_env_diff`, `stack_sync`.

Planning: `stack_recommend`, `stack_apply`.

Project registry: `stack_projects_list`, `stack_upgrade`.

`json: true` returns the CLI's `--json` object instead of human text. These tools take it: `stack_list`, `stack_info`, `stack_status`, `stack_env_show`, `stack_env_diff`, `stack_doctor`, `stack_providers`, `stack_projects_list`, `stack_deps` and `stack_templates_list`.

Every tool rejects an argument name its input schema does not declare, and lists the accepted ones, rather than running without it. A blank string (`"  "`) counts as missing for a required argument and is rejected for an optional one.

## Resources (up to 3)

Each is listed only when the file exists in the server's working directory (resources do not take `cwd`).

- `stack://current/.stack.toml`
- `stack://current/.stack.local.toml`
- `stack://current/.mcp.json`

The agent can read these directly - no tool call needed - so it always knows the project state before acting.

Full tool + resource reference: **[stack.ashlr.ai/docs/mcp](https://stack.ashlr.ai/docs/mcp)**.

## Local lane bridge (source only)

`src/local-lane.ts` serves the Locus, Lexicon and Stack MCP servers behind one loopback HTTP endpoint for local agent lanes. It is not in the npm package (the build bundles only `src/server.ts`), so run it from a clone with Bun:

```bash
bun packages/mcp/src/local-lane.ts serve [--port <n>]   # prints the endpoint on stderr
bun packages/mcp/src/local-lane.ts smoke --json         # one-shot health check
```

- It starts `locus-mcp` and `lexicon mcp` from PATH and this package's `src/server.ts` as stdio children, and republishes their tools as `<server>__<tool>`, for example `lexicon__list_terms` or `stack__stack_list`.
- `serve` listens on `http://127.0.0.1:<port>/mcp`. Without `--port` it picks a free port; a port outside 0-65535 exits 2. An upstream that fails to start is reported on stderr and left out; the others are still served.
- `smoke` starts the bridge on a free port, lists tools over HTTP and calls the read-only `lexicon__list_terms`. It exits 0 only when all three upstreams list tools and that call succeeds. Run it directly, not through `bun run`, which echoes the command into the JSON.
- It binds to 127.0.0.1 only, accepts only `127.0.0.1:<port>` and `localhost:<port>` as the Host, and refuses any request with an `Origin` header (a browser). It has no authentication: any local process can call it, and it exposes mutating tools such as `locus__locus_request_pin` and `stack__stack_add`.

## How secrets are handled

Stack handles credential values in memory during setup and records the secrets you select through [Phantom Secrets](https://phm.dev/secrets) on your machine. Refer to secrets by slot *name* (like `SUPABASE_URL` or `SUPABASE_ANON_KEY`), not by value. Tool results are the CLI's text output plus an `isError` flag; they are not a secret-redaction boundary.

## Part of the Ashlr ecosystem

This server lets agents drive Stack, one tool in the [Ashlr ecosystem](https://github.com/ashlrai/ashlr-stack#part-of-the-ashlr-ecosystem). Together these tools aim to be an autonomous, code-first, agent-native software factory, chasing open-source RSI (recursive self-improvement). Agents do the work, and the human acts as a passive board member. Stack is the service layer, alongside Phantom (runs the agents), [Phantom Secrets](https://github.com/ashlrai/phantom-secrets) (vault), [Locus](https://github.com/ashlrai/locus) (identity plane), [Lexicon](https://github.com/ashlrai/lexicon) (voice lexicon), [Ashlr Markdown](https://github.com/ashlrai/ashlr-md) and the [Ashlr plugin](https://github.com/ashlrai/ashlr-plugin). `stack doctor --ecosystem` shows which of these are installed; it is read-only.

## Contributing

Coding agents maintain this package through pull requests in [ashlrai/ashlr-stack](https://github.com/ashlrai/ashlr-stack). Humans and agents follow the same [contributor path](https://github.com/ashlrai/ashlr-stack/blob/main/CONTRIBUTING.md#contribute-with-an-agent): fork, install, run the checks, open a PR, and merge through the merge queue once the required CI Gate check passes.

## Links

- Docs - [stack.ashlr.ai/docs](https://stack.ashlr.ai/docs)
- MCP reference - [stack.ashlr.ai/docs/mcp](https://stack.ashlr.ai/docs/mcp)
- Repo - [github.com/ashlrai/ashlr-stack](https://github.com/ashlrai/ashlr-stack)
- Issues - [github.com/ashlrai/ashlr-stack/issues](https://github.com/ashlrai/ashlr-stack/issues)

## License

MIT. See [LICENSE](./LICENSE).
