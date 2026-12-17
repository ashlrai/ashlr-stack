# Phantom wiring in `stack apply`

This describes the current source behavior of `wirePhantomForRecipe` in [`phantom-wire.ts`](../packages/core/src/ai/phantom-wire.ts), which [`stack apply`](../packages/cli/src/commands/apply.ts) runs after at least one provider has been provisioned. It is an inventory check and example generator, not a verification or deployment mechanism. If provisioning partly succeeds, wiring receives the whole recipe, including providers that failed provisioning; its results do not prove a provider was provisioned successfully.

**Signature verification is not implemented.** Recipe signature verification is **not implemented**, and webhook signature verification is **not implemented** either.

## Recipe trust

Recipe manifests are unsigned. Stack does not verify their origin or integrity: someone able to alter a recipe can change its contents before it is applied. Reading a local recipe checks provider names against the catalog, but a known name does not establish who authored the recipe or whether it was changed. Review recipes and use a trusted source before applying them; applying a recipe provisions its listed providers.

## Vault inventory

For each known provider, wiring compares the catalog's declared secret names with the project's `phantom list --json` inventory. Wiring reads names and metadata, not values, and never writes placeholder or real secrets to the vault. The provider provisioning flow handles real values. `stack apply` prints one summary line and, when something is missing or skipped, a hint. For a Stripe and GitHub recipe whose vault holds `STRIPE_SECRET_KEY` but not `GITHUB_TOKEN`:

```text
  secrets in vault 1 · missing 1 · webhooks 2
  (not in Phantom: GITHUB_TOKEN — store with `phantom add <NAME>`)
```

| Result | Meaning | Does not mean |
| --- | --- | --- |
| `present` | A `provider:SECRET_NAME` catalog name found in the inventory. | The value is valid, current, usable by the provider, or available to a webhook handler. |
| `missing` | A catalog name absent from the inventory. | A failure: apply carries on. Store the real value yourself; wiring never writes it. |
| `skipped` | Phantom is not installed, the inventory could not be read, or the provider is not in the catalog. | That secrets are absent or present. Treat it as unknown. |
| `webhooks` | Absolute paths of the example files written. | That a webhook endpoint is registered, deployed or authenticated. |

The catalog does not declare webhook secrets such as `STRIPE_WEBHOOK_SECRET`, so the inventory never reports them as present or missing. Webhook examples are still written when the inventory is unavailable. Errors other than a missing Phantom install propagate, and the CLI reports any wiring failure as a warning, so a completed apply alone is not evidence that wiring succeeded. `--noWire` skips both the inventory check and example generation; it does not disable provider provisioning.

## Webhook examples

Wiring writes a commented webhook example to `.stack/webhooks/<provider>.ts` for these providers only:

| Provider | Signature header read | Secret named in the example | Verification hint in the TODO |
| --- | --- | --- | --- |
| stripe | `stripe-signature` | `STRIPE_WEBHOOK_SECRET` | `stripe.webhooks.constructEvent` |
| clerk | `svix-signature` | `CLERK_WEBHOOK_SECRET` | `new Webhook(secret).verify(body, headers)` |
| supabase | `x-supabase-signature` | `SUPABASE_WEBHOOK_SECRET` | `x-supabase-signature` |
| github | `x-hub-signature-256` | `GITHUB_WEBHOOK_SECRET` | `x-hub-signature-256` |

Every line of each file, including the handler and its `TODO(security)` reminder, is a comment. The examples do not retrieve a secret or verify a signature. This is the handler part of the generated Stripe example:

```ts
// export async function handleStripeWebhook(req: Request): Promise<Response> {
//   const signature = req.headers.get("stripe-signature");
//   if (!signature) return new Response("Missing signature", { status: 400 });
//   const body = await req.text();
//   // TODO(security): signature verification is NOT implemented here. The
//   // header check above proves only that a signature header arrived; its
//   // value is never compared to anything. Until this TODO is done, `body`
//   // is unauthenticated, attacker-controlled input — anyone who can POST
//   // to this endpoint can forge a stripe webhook.
//   // Stripe: `stripe.webhooks.constructEvent` — HMAC-SHA256 with timestamp tolerance.
//   // Verify over the exact raw body bytes with the webhook secret
//   // (`phantom reveal STRIPE_WEBHOOK_SECRET`) and compare in
//   // constant time; reject missing or invalid signatures, and only then
//   // parse, trust, or act on the body.
//   return new Response("ok", { status: 200 });
// }
```

If uncommented as generated, a request with any non-empty value in the signature header receives a 200 after its body is read. The header's presence does not authenticate the sender or payload; anyone able to reach the endpoint can forge a request. Even uncommented, the TODO stays a comment: it is a reminder, not a verifier.

Before deploying a handler, implement the provider's current documented verification scheme, including its required headers, exact raw request body, secret and any replay protection. Reject missing or invalid signatures before parsing, trusting, or acting on the payload. Use the provider's supported verification library where available and constant-time comparison where implementing a MAC comparison. The hints are starting points, not proof of a working integration; consult the provider's documentation for the actual webhook product and configuration.

Example generation overwrites an existing file at the same path. Preserve custom work elsewhere before applying the recipe again.
