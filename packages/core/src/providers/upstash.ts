import { makeApiKeyProvider } from "./_api-key.ts";
import { verifyJson } from "./_helpers.ts";

/**
 * Upstash uses HTTP Basic auth with email + Management API key. For v1 we
 * accept a single pasted string in the form "email:token" which becomes the
 * base64 Authorization header. Thicker provisioning (create Redis / Kafka /
 * QStash) lands in a future wave.
 */
export default makeApiKeyProvider({
  name: "upstash",
  displayName: "Upstash",
  category: "database",
  docs: "https://upstash.com/docs/devops/developer-api",
  secretName: "UPSTASH_MANAGEMENT_TOKEN",
  howTo:
    "Grab a Management API key at https://console.upstash.com/account/api; paste as email:token",
  dashboard: "https://console.upstash.com",
  verify: (key) =>
    verifyJson(
      "https://api.upstash.com/v2/redis/databases",
      { headers: { Authorization: `Basic ${Buffer.from(key).toString("base64")}` } },
      (body: unknown) => ({ databases: String(Array.isArray(body) ? body.length : 0) }),
    ),
});
