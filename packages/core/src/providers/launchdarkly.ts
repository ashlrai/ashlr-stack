import { makeApiKeyProvider } from "./_api-key.ts";
import { verifyJson } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "launchdarkly",
  displayName: "LaunchDarkly",
  category: "featureflags",
  docs: "https://apidocs.launchdarkly.com/",
  secretName: "LAUNCHDARKLY_API_TOKEN",
  howTo:
    "Create an API access token at LaunchDarkly → Account settings → Authorization. You will also need your SDK key from LaunchDarkly → Environments.",
  dashboard: "https://app.launchdarkly.com",
  // GET /api/v2/caller-identity is a lightweight endpoint that returns
  // metadata about the token without requiring any specific permission scope.
  verify: (key) =>
    verifyJson(
      "https://app.launchdarkly.com/api/v2/caller-identity",
      { headers: { Authorization: key, Accept: "application/json" } },
      (body: { accountId?: string; tokenType?: string }) => ({
        accountId: body.accountId ?? "",
        tokenType: body.tokenType ?? "api",
      }),
    ),
});
