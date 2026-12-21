# @ashlr/stack-site

Marketing site source for Ashlr Stack, targeting **stack.ashlr.ai**. Deployment is qualified separately.

## Source and verification boundary

The site combines Astro pages and React demos with the shared <!-- fresh:begin provider-count -->39<!-- fresh:end -->-provider
catalog. Terminal and Claude Code sequences are illustrative browser demos;
they do not run an attached client or prove provider provisioning, credential
storage or application acceptance. Scripts build static output for separate
preview and production qualification.

The source includes responsive layouts, keyboard interactions and
reduced-motion branches. Accessibility, contrast, viewport fit and animated
behavior must be verified against the exact built artifact; this README is
not a universal WCAG or mobile-support receipt. Public delivery, provider
activation and the installed CLI/MCP runtime are separate checks.

GitHub links use `github.com/ashlrai/ashlr-stack`. `build` copies the reviewed
root install scripts into public output and synchronizes the selected
Phantom branding; source presence does not prove those URLs are deployed or
that an installer has been executed successfully. Check current public
package/runtime instructions before using any installation example.

## Run

```bash
bun install --frozen-lockfile   # from the repo root (where bun.lockb lives)
cd packages/site
bun run dev        # http://localhost:4321 (regenerates src/lib/cli-ref.generated.ts first)
bun run build      # static site → ./dist (same pre-steps as dev)
bun run preview    # serve the built site
bun run typecheck  # astro check + tsc --noEmit
```

## Stack

- **Astro 5** - static output (no server adapter is configured), with the
  `@astrojs/react`, `@astrojs/mdx` and `@astrojs/sitemap` integrations plus the
  local `agentIndex` integration (`scripts/agent-index.mjs`) that writes `llms.txt`
- **React islands** only where interactivity matters, hydrated with
  `client:visible` or `client:idle`: the home page's `GenerateStackDemo`,
  `OneCommand`, `StackREPL`,
  `HowItWorksTabs`, `StackBuilder`, `TemplateExplorer`, `UseCases`,
  `McpClientsGrid`, `ClaudeCodeDemo` and `FAQ`, plus `SmoothScroll` and
  `StickyInstall`, which `src/layouts/Base.astro` mounts on the home page only
- **Tailwind CSS 4** - via `@tailwindcss/vite`, theme tokens in `src/styles/global.css`
- **Framer Motion** - reduced-motion-aware transitions in `OneCommand`,
  `ClaudeCodeDemo` and `StackBuilder`
- **GSAP ScrollTrigger and Lenis** - home-page smooth scrolling and scroll
  choreography (`SmoothScroll`, `src/lib/motion/scroll.ts`); Lenis is skipped
  under `prefers-reduced-motion`
- **simple-icons v13** - provider marks emitted as static SVGs under `/marks/` at build time from
  `node_modules/simple-icons/icons/*.svg` (see `src/lib/icons.ts`)

## Layout

`src/pages/index.astro` composes the landing page from `src/components/`.
`src/layouts/` supplies the shared chrome (`Base.astro`), the docs sidebar
layout (`Docs.astro`, navigation in `src/lib/docs-nav.ts`) and the launch-note
layouts. Other routes:

- `src/pages/docs/` - the documentation pages served under `/docs`
- `src/pages/providers/[slug].astro` and `src/pages/use-cases/[slug].astro` -
  one generated page per catalog provider and per use case
- `src/pages/compare/` - comparison pages
- `src/pages/launch/` - launch notes (the sitemap skips the noindex ones)
- `src/pages/feed.xml.ts` - the RSS feed
- `src/pages/api/recommend.ts` - only its GET response is prerendered on the
  static deploy; POST needs a server adapter, and `StackBuilder` falls back to
  in-browser retrieval

`src/lib/providers.ts` and `src/lib/icons.ts` provide the provider catalog and
brand marks. `bun run gen:cli-ref` writes `src/lib/cli-ref.generated.ts`,
`src/lib/mcp-ref.generated.ts`, `src/lib/site-facts.generated.ts`,
`src/data/site-facts.json`, `public/mcp.json`, `public/.well-known/ai-plugin.json`,
`public/openapi.json`, and `public/llms-full.txt` (from `src/data/llms-full.txt`);
edit their sources instead of the generated files.

## Design notes

- Keep sample output visibly illustrative and tied to actual command syntax.
  Review copied examples when commands or flags change.
- Do not turn catalog descriptions, mock counts or simulated outcomes into
  customer, provider or runtime acceptance claims.
- Keep credential values out of examples. Dedicated config slots refer to
  names, but user-supplied text and metadata still need review before sharing.
- Preserve reduced-motion and keyboard paths, and verify their behavior on
  the final built artifact.
- Catalog identities come from `packages/core/src/catalog.ts`; category
  counts should follow its current category list rather than old prose.

## License

MIT. See [LICENSE](../../LICENSE).

## Agent discoverability checks

Run the production build and inspect the emitted artifacts with:

```bash
HOME=$(mktemp -d) bun test packages/site/tests/discoverability.test.ts # from repo root
```

The test builds through the existing site command and requires Python 3.9 or newer for
standard-library XML parsing. It checks every HTML page's canonical URL,
OpenGraph metadata, description, H1 and heading order; parses JSON-LD; checks
sitemap coverage; and verifies the generated agent index.

`astro build` generates `public/llms.txt` and `dist/llms.txt` from the root README,
rendered documentation headings and `src/data/agent-guide.txt`. Edit those sources,
then rebuild and include the generated index in the change. Source version comes
from the CLI manifest. `public/llms-full.txt` is rendered from
`src/data/llms-full.txt` by `bun run gen:cli-ref` (which `build` runs first).
The sitemap excludes launch notes marked noindex.

## Deploy

Vercel hosts the site; `vercel.json` holds the build settings and the security
and cache headers. A merge to `main` that touches the site or the sources it
reads runs `.github/workflows/deploy-site.yml`. The workflow waits for CI Gate
to be green on that commit. When the `VERCEL_TOKEN` repo secret is set it then
runs `vercel pull`, `vercel build --prod` and `vercel deploy --prebuilt --prod`
from this directory; without the secret the job skips and leaves the deploy to
Vercel's Git integration. `scripts/vercel-ignore-site.sh` is Vercel's ignored
build step and skips a build when no site input changed.

After a deploy, these should each return 200: [/](https://stack.ashlr.ai/),
[/docs](https://stack.ashlr.ai/docs),
[/llms.txt](https://stack.ashlr.ai/llms.txt),
[/robots.txt](https://stack.ashlr.ai/robots.txt),
[/sitemap-index.xml](https://stack.ashlr.ai/sitemap-index.xml) and
[/manifest.webmanifest](https://stack.ashlr.ai/manifest.webmanifest).

## Part of the Ashlr ecosystem

This site is the public face of Stack, one tool in the [Ashlr ecosystem](https://github.com/ashlrai/ashlr-stack#part-of-the-ashlr-ecosystem). Together these tools aim to be an autonomous, code-first, agent-native software factory, chasing open-source RSI (recursive self-improvement). Agents do the work, and the human acts as a passive board member. Agents read the site too: the build publishes `llms.txt` and `llms-full.txt` for them (see the checks above).

## Contributing

Coding agents maintain the site through pull requests in [ashlrai/ashlr-stack](https://github.com/ashlrai/ashlr-stack). Humans and agents follow the same [contributor path](https://github.com/ashlrai/ashlr-stack/blob/main/CONTRIBUTING.md#contribute-with-an-agent): fork, install, run the checks, open a PR, and merge through the merge queue once the required CI Gate check passes. Versions, counts and install commands on the pages are generated by `bun run gen:cli-ref`, which `dev` and `build` run first, so edit the sources rather than the generated files; [STACK.md](../../STACK.md#agent-quickstart-from-a-clone) lists them. The build rewrites tracked files, so review that diff before committing. A merge to `main` that touches the site deploys it through `.github/workflows/deploy-site.yml`.
