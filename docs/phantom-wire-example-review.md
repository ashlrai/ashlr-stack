# Review a Phantom wire webhook example

## How will this handler verify the provider's signature before trusting the request body?

> `TODO(security): signature verification is NOT implemented here.`

Start with [Webhook examples in the Phantom wiring guide](phantom-wiring-status.md#webhook-examples)
to see what Stack generates and which verification steps a handler needs before deployment.
To review how Stack chooses the example and writes it to disk, open
[`phantom-wire.ts`](../packages/core/src/ai/phantom-wire.ts).
