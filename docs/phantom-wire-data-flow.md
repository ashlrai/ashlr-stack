# Phantom wire data flow

Start with the [Phantom wiring guide](phantom-wiring-status.md) to see how
`stack apply` checks secret names in Phantom and writes commented webhook
examples.

For structured results, call
[`wirePhantomForRecipe(recipe, { cwd })`](../packages/core/src/index.ts) from
`@ashlr/stack-core`. Its [`WireResult`](../packages/core/src/ai/phantom-wire.ts)
reports `present`, `missing`, `skipped`, and `webhooks`.

## Webhook verification reminder

Generated webhook stubs stay fully commented out. Their verification reminder
keeps this wording, with `<provider>`, `<PROVIDER>_WEBHOOK_SECRET`, and
`<verification hint>` filled in per provider:

```ts
//   // TODO(security): signature verification is NOT implemented here. The
//   // header check above proves only that a signature header arrived; its
//   // value is never compared to anything. Until this TODO is done, `body`
//   // is unauthenticated, attacker-controlled input — anyone who can POST
//   // to this endpoint can forge a <provider> webhook.
//   // <verification hint>
//   // Verify over the exact raw body bytes with the webhook secret
//   // (`phantom reveal <PROVIDER>_WEBHOOK_SECRET`) and compare in
//   // constant time; reject missing or invalid signatures, and only then
//   // parse, trust, or act on the body.
```
