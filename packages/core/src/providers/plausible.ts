import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";
import { bearerHeaders } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "plausible",
  displayName: "Plausible",
  category: "analytics",
  docs: "https://plausible.io/docs/stats-api",
  secretName: "PLAUSIBLE_API_KEY",
  howTo:
    "Generate an API key at https://plausible.io/settings and note your site ID (the domain you track).",
  dashboard: "https://plausible.io",
  // /api/v1/sites lists all sites — read-only, confirms key validity.
  verify: (key) =>
    verifyListCount("https://plausible.io/api/v1/sites", bearerHeaders(key), "sites", "sites"),
});
