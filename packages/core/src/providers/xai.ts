import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";
import { bearerHeaders } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "xai",
  displayName: "xAI",
  category: "ai",
  docs: "https://docs.x.ai/api",
  secretName: "XAI_API_KEY",
  howTo: "Create a key at https://console.x.ai",
  dashboard: "https://console.x.ai",
  verify: (key) => verifyListCount("https://api.x.ai/v1/models", bearerHeaders(key), "models"),
});
