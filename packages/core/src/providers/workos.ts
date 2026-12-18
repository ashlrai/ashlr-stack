import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";
import { bearerHeaders } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "workos",
  displayName: "WorkOS",
  category: "auth",
  docs: "https://workos.com/docs/reference/api",
  secretName: "WORKOS_API_KEY",
  howTo: "Find your API key in the WorkOS dashboard → API Keys.",
  dashboard: "https://dashboard.workos.com",
  verify: (key) =>
    verifyListCount(
      "https://api.workos.com/organizations?limit=1",
      bearerHeaders(key, { "Content-Type": "application/json" }),
      "organizations",
    ),
});
