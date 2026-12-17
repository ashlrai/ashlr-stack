# Phantom wire example source map

See [Webhook examples in the Phantom wiring guide](phantom-wiring-status.md#webhook-examples)
for the generated files and their verification requirements.

- [`writeWebhookStub`](../packages/core/src/ai/phantom-wire.ts#L111) writes the example to `.stack/webhooks/<provider>.ts`.
- [`webhookStubFor`](../packages/core/src/ai/phantom-wire.ts#L118) builds the commented handler.
- [`verificationHintFor`](../packages/core/src/ai/phantom-wire.ts#L155) supplies the provider-specific hint in the verification reminder.
