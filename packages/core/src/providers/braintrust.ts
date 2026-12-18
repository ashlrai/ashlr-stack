import { makeApiKeyProvider } from "./_api-key.ts";
import { bearerHeaders, verifyJson } from "./_helpers.ts";

/**
 * Braintrust — LLM eval + observability. v1 accepts a Braintrust API key
 * (create at https://www.braintrust.dev/app/settings/api-keys) and verifies
 * via /v1/organization (hits `https://api.braintrust.dev`).
 */
export default makeApiKeyProvider({
  name: "braintrust",
  displayName: "Braintrust",
  category: "ai",
  docs: "https://www.braintrust.dev/docs",
  secretName: "BRAINTRUST_API_KEY",
  howTo: "Create a key at https://www.braintrust.dev/app/settings/api-keys",
  dashboard: "https://www.braintrust.dev/app",
  verify: (key) =>
    verifyJson(
      "https://api.braintrust.dev/v1/organization",
      { headers: bearerHeaders(key) },
      (body: { objects?: Array<{ id?: string; name?: string }> }) => {
        const first = body.objects?.[0];
        return first?.id ? { id: first.id, name: first.name ?? "" } : undefined;
      },
    ),
});
