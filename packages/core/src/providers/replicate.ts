import { makeApiKeyProvider } from "./_api-key.ts";
import { bearerHeaders, verifyJson } from "./_helpers.ts";

/**
 * Replicate — run open-source ML models via API. v1 accepts a Replicate API
 * token (users create at https://replicate.com/account/api-tokens) and
 * verifies via a GET /account call.
 */
export default makeApiKeyProvider({
  name: "replicate",
  displayName: "Replicate",
  category: "ai",
  docs: "https://replicate.com/docs/reference/http",
  secretName: "REPLICATE_API_TOKEN",
  howTo: "Create a token at https://replicate.com/account/api-tokens",
  dashboard: "https://replicate.com",
  verify: (key) =>
    verifyJson(
      "https://api.replicate.com/v1/account",
      { headers: bearerHeaders(key) },
      (body: { username?: string; type?: string }) =>
        body.username ? { username: body.username, type: body.type ?? "" } : undefined,
    ),
});
