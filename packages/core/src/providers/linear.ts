import { makeApiKeyProvider } from "./_api-key.ts";
import { verifyJson } from "./_helpers.ts";

/**
 * Linear — v1 uses a personal API key (users create one at
 * https://linear.app/settings/api). OAuth is deferred to when we register the
 * Ashlr Stack app with Linear (see provider-auth-matrix.md).
 */
export default makeApiKeyProvider({
  name: "linear",
  displayName: "Linear",
  category: "tickets",
  docs: "https://developers.linear.app/docs",
  secretName: "LINEAR_API_KEY",
  howTo: "Create a personal API key at https://linear.app/settings/api",
  dashboard: "https://linear.app",
  mcp: {
    name: "linear",
    type: "stdio",
    command: "npx",
    args: ["-y", "mcp-linear"],
    env: { LINEAR_API_KEY: "$(phantom reveal LINEAR_API_KEY)" },
  },
  // GraphQL POST but a read-only `{ viewer }` query — opt-in idempotent.
  verify: (key) =>
    verifyJson(
      "https://api.linear.app/graphql",
      {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: key },
        body: JSON.stringify({ query: "{ viewer { id name email } }" }),
      },
      (body: { data?: { viewer?: { id: string; name: string; email: string } } }) => {
        const viewer = body.data?.viewer;
        return viewer?.id ? { id: viewer.id, name: viewer.name, email: viewer.email } : undefined;
      },
    ),
});
