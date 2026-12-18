import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";
import { bearerHeaders } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "hetzner",
  displayName: "Hetzner",
  category: "cloud",
  docs: "https://docs.hetzner.cloud/",
  secretName: "HETZNER_API_TOKEN",
  howTo: "Create an API token in Hetzner Cloud Console → Project → Security → API Tokens.",
  dashboard: "https://console.hetzner.cloud",
  // GET /v1/locations is a lightweight public-ish endpoint that returns
  // available datacenters — valid for any token, no side effects.
  verify: (key) =>
    verifyListCount(
      "https://api.hetzner.cloud/v1/locations",
      bearerHeaders(key, { Accept: "application/json" }),
      "locations",
      "locations",
    ),
});
