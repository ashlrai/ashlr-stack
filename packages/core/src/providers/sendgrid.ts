import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";
import { bearerHeaders } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "sendgrid",
  displayName: "SendGrid",
  category: "email",
  docs: "https://docs.sendgrid.com/api-reference",
  secretName: "SENDGRID_API_KEY",
  howTo: "Paste an API key from https://app.sendgrid.com/settings/api_keys.",
  dashboard: "https://app.sendgrid.com",
  verify: (key) =>
    verifyListCount("https://api.sendgrid.com/v3/scopes", bearerHeaders(key), "scopes", "scopes"),
});
