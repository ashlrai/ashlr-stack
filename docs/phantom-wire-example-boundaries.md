# Phantom wire example boundaries

Start with [Webhook examples in the Phantom wiring guide](phantom-wiring-status.md#webhook-examples). That guide shows the generated handler shape and the `TODO(security)` reminder that still leaves signature verification for you to implement.

## What this example proves

The generated file is a commented example in `.stack/webhooks/<provider>.ts`.
It shows the handler shape, the signature-header read, the body read, and the placeholder success response.
It does **not** verify the provider signature or make the request body trustworthy.

## One obvious path

1. Read the [review note](phantom-wire-example-review.md).
2. Check the [source map](phantom-wire-example-source-map.md).
3. Confirm the warning in the [signature review](phantom-wire-signature-review.md).
4. Use the [review questions](phantom-wire-review-questions.md) before you ship.

## Agent-native API and CLI paths

Use the typed API in [`wirePhantomForRecipe`](../packages/core/src/index.ts) to inspect the generated webhook paths and inventory results in code.
Use the CLI path in [`stack apply`](../packages/cli/src/commands/apply.ts) to generate the example from a recipe.

## Boundary to keep in mind

A present signature header proves only that a caller sent a value.
A successful body read proves only that the body was read.
A placeholder `200` response proves only that the example returned success.

Until you add real provider verification, treat the request body as unauthenticated, attacker-controlled input.
For the current caveats in plain words, read [Phantom wire example caveats](phantom-wire-example-caveats.md).
