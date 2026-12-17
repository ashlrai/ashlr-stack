# Phantom wire assumptions

Use a recipe you trust. Stack applies unsigned recipes and checks secret names
against the Phantom vault inventory. A name match only confirms the name was
listed. Stack writes commented webhook examples that require signature
verification before deployment.

Start with the [Phantom wiring guide](phantom-wiring-status.md) for details on
recipe trust, vault results, and webhook examples. To get those inventory
results and example paths in code, call
[`wirePhantomForRecipe(recipe, { cwd })`](../packages/core/src/ai/phantom-wire.ts)
from [`@ashlr/stack-core`](../packages/core/src/index.ts).
