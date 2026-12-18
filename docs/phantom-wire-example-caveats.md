# Phantom wire example caveats

Start with [Webhook examples in the Phantom wiring guide](phantom-wiring-status.md#webhook-examples). That guide is the source of truth for what Stack writes.

## What the example does not prove

- A signature header by itself does not prove who sent the request.
- The request body stays untrusted until you verify the signature.
- The generated file is a commented example, not a deployed or verified handler.
- Running `stack apply` can overwrite the example file.

## One obvious next step

Read the [review note](phantom-wire-example-review.md), then implement verification in your own handler with the typed API in [`wirePhantomForRecipe`](../packages/core/src/ai/phantom-wire.ts) and the CLI path in [`stack apply`](../packages/cli/src/commands/apply.ts).

Use the [review questions](phantom-wire-review-questions.md) before you ship the handler.
