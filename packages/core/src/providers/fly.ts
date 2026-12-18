import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";
import { bearerHeaders } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "fly",
  displayName: "Fly.io",
  category: "deploy",
  docs: "https://fly.io/docs/machines/api",
  secretName: "FLY_API_TOKEN",
  howTo: "Run `fly auth token` or create one at https://fly.io/user/personal_access_tokens",
  dashboard: "https://fly.io/dashboard",
  verify: (key) =>
    verifyListCount("https://api.machines.dev/v1/apps", bearerHeaders(key), "apps", "apps"),
});
