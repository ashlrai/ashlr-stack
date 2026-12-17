# Phantom wire data flow

Start with the [Phantom wiring guide](phantom-wiring-status.md) to see how
`stack apply` checks secret names in Phantom and writes commented webhook
examples.

For structured results, call
[`wirePhantomForRecipe(recipe, { cwd })`](../packages/core/src/index.ts) from
`@ashlr/stack-core`. Its [`WireResult`](../packages/core/src/ai/phantom-wire.ts)
reports `present`, `missing`, `skipped`, and `webhooks`.
