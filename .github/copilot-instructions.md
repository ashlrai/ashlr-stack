# GitHub Copilot instructions

[AGENTS.md](../AGENTS.md) is the canonical brief for every coding agent working in `ashlr-stack` (Codex, Claude Code, Cursor, GitHub Copilot, Gemini CLI, Grok, Devin, Aider, Windsurf, or a local model). Read it before changing anything; it wins over this file if they ever disagree.

Quick reference (details and exceptions live in AGENTS.md and CONTRIBUTING.md):

- Toolchain: Bun
- Setup: `node scripts/setup.mjs` (or `bun install --frozen-lockfile`)
- Test: `HOME=$(mktemp -d) bun test`
- Before opening a PR: `bun run typecheck && bun run lint`
- Open a focused PR against the default branch; never force-push shared branches or bypass required checks.
- Never commit secrets, tokens or personal data.
