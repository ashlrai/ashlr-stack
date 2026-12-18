import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";

export default makeApiKeyProvider({
  name: "postmark",
  displayName: "Postmark",
  category: "email",
  docs: "https://postmarkapp.com/developer/api/overview",
  secretName: "POSTMARK_ACCOUNT_TOKEN",
  howTo: "Paste an account token from https://account.postmarkapp.com/api_tokens.",
  dashboard: "https://account.postmarkapp.com",
  verify: (key) =>
    verifyListCount(
      "https://api.postmarkapp.com/servers",
      { "X-Postmark-Account-Token": key, Accept: "application/json" },
      "servers",
      "Servers",
    ),
});
