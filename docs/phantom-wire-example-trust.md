# Trusting a Phantom wire example

The generated webhook example is entirely commented out. Its verification
reminder is guidance for the handler author; it does not implement signature
verification. A signature header alone does not authenticate a request.

Before deploying a handler or trusting its body, implement and test the
provider's signature verification over the exact raw body. Reject missing or
invalid signatures. See the [signature review](phantom-wire-signature-review.md)
for the follow-up and the [reading guide](phantom-wire-example-reading-guide.md)
for the example's flow.
