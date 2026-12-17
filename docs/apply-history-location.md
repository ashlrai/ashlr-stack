# Where to find the `stack apply` history

Start with the root changelog. The site copies the same entries.

1. **0.1.0.** The [root entry](../CHANGELOG.md#010--2026-04-19-superseded-by-011)
   introduces `stack apply [recipe-id]` and includes later edits.
   [Site copy](../packages/site/src/data/CHANGELOG.md#010--2026-04-19-superseded-by-011).
2. **0.2.1.** The [root entry](../CHANGELOG.md#021-2026-10-16) records the fix
   in the `stack apply` placeholder-secret bullet.
   [Site copy](../packages/site/src/data/CHANGELOG.md#021-2026-10-16).
3. **0.2.2.** The [release note](../CHANGELOG.md#022-2026-10-25) records that
   0.2.1 was tagged but failed to publish to npm. The fix shipped in 0.2.2.

Originally, wiring attempted to add `TODO_STACK_APPLY` for each declared secret.
Phantom rejected those attempts, so they did not create placeholders; the
reported `envelopes` count was always zero. The 0.2.1 fix removed the attempts
and replaced `WireResult.envelopes` with `present` and `missing`. Wiring checks
secret names without writing values; provider setup may separately store real
credentials. To add a required missing value, run `phantom add <NAME>` in a
trusted terminal and enter the value at the prompt.

Run `stack --version` and `stack apply --help` to check your installation.
For more detail, see the [placeholder history](apply-placeholder-history.md).
For a failed run, see [apply troubleshooting](apply-troubleshooting.md).
