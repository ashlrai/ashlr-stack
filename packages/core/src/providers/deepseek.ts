import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";
import { bearerHeaders } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "deepseek",
  displayName: "DeepSeek",
  category: "ai",
  docs: "https://api-docs.deepseek.com",
  secretName: "DEEPSEEK_API_KEY",
  howTo: "Create a key at https://platform.deepseek.com/api_keys",
  dashboard: "https://platform.deepseek.com",
  verify: (key) =>
    verifyListCount("https://api.deepseek.com/v1/models", bearerHeaders(key), "models"),
});
