import { makeApiKeyProvider } from "./_api-key.ts";
import { verifyJson } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "datadog",
  displayName: "Datadog",
  category: "observability",
  docs: "https://docs.datadoghq.com/api/latest/",
  secretName: "DD_API_KEY",
  howTo:
    "Create an API key at https://app.datadoghq.com/organization-settings/api-keys. This adapter validates and stores that key only.",
  dashboard: "https://app.datadoghq.com",
  // GET /api/v1/validate — requires only the API key in the header.
  verify: (key) =>
    verifyJson(
      "https://api.datadoghq.com/api/v1/validate",
      { headers: { "DD-API-KEY": key, Accept: "application/json" } },
      (body: { valid?: boolean }) => (body.valid ? { valid: "true" } : undefined),
    ),
});
