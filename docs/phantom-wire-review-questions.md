# Phantom wire review questions

Start with the [Phantom wiring guide](phantom-wiring-status.md). For the typed
inventory results and example paths, see
[`wirePhantomForRecipe`](../packages/core/src/index.ts).

- Who supplied the recipe, and who reviewed it before running `stack apply`?
- Which vault entries were present, missing, or skipped?
- How will the deployed handler verify the provider's signature before it acts on the request body?
