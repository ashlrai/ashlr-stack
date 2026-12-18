import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";
import { bearerHeaders } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "posthog",
  displayName: "PostHog",
  category: "analytics",
  docs: "https://posthog.com/docs/api",
  secretName: "POSTHOG_PERSONAL_API_KEY",
  howTo: "Create a personal API key at https://app.posthog.com/me/settings (scope: all)",
  dashboard: "https://app.posthog.com",
  mcp: {
    name: "posthog",
    type: "sse",
    url: "https://mcp.posthog.com/sse",
    headers: { Authorization: "Bearer $(phantom reveal POSTHOG_PERSONAL_API_KEY)" },
  },
  verify: (key) =>
    verifyListCount(
      "https://app.posthog.com/api/projects",
      bearerHeaders(key),
      "projects",
      "results",
    ),
});
