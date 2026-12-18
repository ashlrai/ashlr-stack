# Phantom wire signature review

The generated webhook example does **not** implement signature verification. It only checks
for the signature header and leaves a `TODO(security)` comment, so the example remains
unauthenticated until you add the provider's real verification step.

See [Webhook examples in the Phantom wiring guide](phantom-wiring-status.md#webhook-examples)
for the exact commented example and what a handler needs before deployment.
