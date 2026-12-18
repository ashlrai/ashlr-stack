import { openaiBaseUrl } from "../base-urls.ts";
import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";
import { bearerHeaders } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "openai",
  displayName: "OpenAI",
  category: "ai",
  docs: "https://platform.openai.com/docs/api-reference",
  secretName: "OPENAI_API_KEY",
  howTo: "Create a key at https://platform.openai.com/api-keys",
  dashboard: "https://platform.openai.com",
  verify: (key) => verifyListCount(`${openaiBaseUrl()}/models`, bearerHeaders(key), "models"),
});
