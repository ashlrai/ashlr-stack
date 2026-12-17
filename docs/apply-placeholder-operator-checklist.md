# Check secrets after `stack apply`

In the project where apply ran, open the saved recipe and the previous apply
output. Run `stack --version` and `stack apply --help` to check your installed
version. Keep apply and vault output in a trusted environment.

- [ ] **Check which providers succeeded.** Missing names alone do not fail
  apply. Provider failures do, and rollback can leave resources behind.
  If any provider succeeds, wiring checks names for the whole recipe, including
  failed providers. Provider setup can store real credentials on its own.
- [ ] **Check the vault and fill required gaps.** When the vault is readable,
  the wiring summary lists missing names.

  ```text
    secrets in vault 0 · missing 1 · webhooks 0
    (not in Phantom: OPENAI_API_KEY — store with `phantom add <NAME>`)
  ```

  For each required missing name, get the real credential from its provider.
  Run `phantom add <NAME>` in a trusted terminal, for example
  `phantom add OPENAI_API_KEY`. Enter the real value when prompted and keep it
  out of command arguments. Automation can pass the real credential from a
  trusted secret source to `phantom add <NAME> --stdin`.

  An unreadable vault or an unknown provider can leave checks incomplete.

  ```text
    secrets in vault 0 · missing 0 · webhooks 0 · skipped 1
    (phantom-wire skipped: openai)
  ```

  Treat skipped providers as unchecked. For skipped checks, a `phantom-wire failed`
  warning, or a missing summary, follow [apply troubleshooting](apply-troubleshooting.md)
  and verify the required names with `phantom list --json`.
  `--noWire` skips both name checks and webhook stubs.
- [ ] **Verify the integration.** Review `stack doctor --json`, then test the
  application against the intended provider. A name in the vault only shows
  that an entry exists. Review any files in `.stack/webhooks/`. Apply can
  write stubs even after provider or vault errors and overwrite them on a
  retry. Save your edits before retrying and add signature verification before
  using a stub.

## Older releases and migration

Historical wiring tried to store the marker `TODO_STACK_APPLY`. Phantom
rejected values passed in command arguments, so the attempts failed and the
old `envelopes` count was always 0. Do not use the marker as a secret value.
That count tells you nothing about the vault's contents.
The [0.2.1 fix](../CHANGELOG.md#021-2026-10-16) removed the
attempts. Its npm publish failed and [0.2.2](../CHANGELOG.md#022-2026-10-25)
superseded it. The [0.3.0](../CHANGELOG.md#030-2026-10-31) and
[Unreleased](../CHANGELOG.md#unreleased) entries describe later behavior.

Review code that reads `WireResult.envelopes` before upgrading. It was replaced
by `present` and `missing`. The changelog gives no procedure for updating
consumers or identifying and replacing any existing placeholders. See the
[migration checklist](apply-placeholder-migration.md) and
[placeholder history](apply-placeholder-history.md).
