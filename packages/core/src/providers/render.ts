import { makeApiKeyProvider } from "./_api-key.ts";
import { bearerHeaders, verifyJson } from "./_helpers.ts";

/**
 * Render — managed deploys for web services, static sites, private services.
 * v1 accepts a user API key (create at https://dashboard.render.com/u/settings).
 * Verification hits /v1/owners.
 */
export default makeApiKeyProvider({
  name: "render",
  displayName: "Render",
  category: "deploy",
  docs: "https://api-docs.render.com",
  secretName: "RENDER_API_KEY",
  howTo: "Create an API key at https://dashboard.render.com/u/settings",
  dashboard: "https://dashboard.render.com",
  verify: (key) =>
    verifyJson(
      "https://api.render.com/v1/owners",
      { headers: bearerHeaders(key, { Accept: "application/json" }) },
      (body: Array<{ owner?: { id?: string; name?: string } }>) => {
        const first = body[0]?.owner;
        return first?.id ? { id: first.id, name: first.name ?? "" } : undefined;
      },
    ),
});
