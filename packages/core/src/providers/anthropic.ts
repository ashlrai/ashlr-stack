import { anthropicBaseUrl } from "../base-urls.ts";
import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";

export default makeApiKeyProvider({
  name: "anthropic",
  displayName: "Anthropic",
  category: "ai",
  docs: "https://docs.anthropic.com/en/api",
  secretName: "ANTHROPIC_API_KEY",
  howTo: "Create a key at https://console.anthropic.com/settings/keys",
  dashboard: "https://console.anthropic.com",
  verify: (key) =>
    verifyListCount(
      `${anthropicBaseUrl()}/v1/models`,
      {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      "models",
    ),
});
