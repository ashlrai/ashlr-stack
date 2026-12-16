# Getting Support

Use the channel that matches what you need. Only security vulnerabilities go to a private channel; everything else is public.

## Ask a question

Use [GitHub Discussions](https://github.com/ashlrai/ashlr-stack/discussions) for setup and usage questions.

Open a [new issue](https://github.com/ashlrai/ashlr-stack/issues/new/choose), choose a blank issue, and start the title with "Question:". Only maintainers can add labels, so you do not need to. Questions asked in issues are read by maintainers. Before asking, check the [README](./README.md), [STACK.md](./STACK.md), and [CHANGELOG.md](./CHANGELOG.md) for compatibility notes.

## Report a bug

Open a [bug report](https://github.com/ashlrai/ashlr-stack/issues/new?template=bug_report.yml) using the template in [.github/ISSUE_TEMPLATE/bug_report.yml](./.github/ISSUE_TEMPLATE/bug_report.yml). Include the Stack version (`stack --version`), the command you ran, and the output. Remove secrets, tokens, and credentials from logs before posting.

## Request a provider

Check `stack providers` first; it lists every provider the installed version supports. To ask for a new one, open a [provider request](https://github.com/ashlrai/ashlr-stack/issues/new?template=provider_request.yml) using the template in [.github/ISSUE_TEMPLATE/provider_request.yml](./.github/ISSUE_TEMPLATE/provider_request.yml).

## Request a feature

To propose a new CLI command, MCP tool, flag, starter template, or workflow improvement, open a [feature request](https://github.com/ashlrai/ashlr-stack/issues/new?template=feature_request.yml) using the template in [.github/ISSUE_TEMPLATE/feature_request.yml](./.github/ISSUE_TEMPLATE/feature_request.yml).

## Report a security issue

**Do not open a public issue for a security vulnerability.** Follow the private process in [SECURITY.md](./SECURITY.md), which uses GitHub Security Advisories. Maintainers acknowledge reports within the timelines stated there.

## Contribute a change

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the dev loop, how to pick an issue, and the PR expectations. Humans and coding agents follow the same [contributor path](./CONTRIBUTING.md#contribute-with-an-agent): fork, install, run the checks, open a PR, and merge through the merge queue once the required CI Gate check passes. Agents should also read [AGENTS.md](./AGENTS.md). Adding a provider is covered in [docs/adding-a-provider.md](./docs/adding-a-provider.md).

## Community conduct

All spaces connected to the project follow the [Code of Conduct](./CODE_OF_CONDUCT.md).
