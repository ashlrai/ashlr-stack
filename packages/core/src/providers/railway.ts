import { makeApiKeyProvider } from "./_api-key.ts";
import { jsonBearerHeaders, verifyJson } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "railway",
  displayName: "Railway",
  category: "deploy",
  docs: "https://docs.railway.app/reference/public-api",
  secretName: "RAILWAY_TOKEN",
  howTo: "Create a team or personal token at https://railway.app/account/tokens",
  dashboard: "https://railway.app/dashboard",
  // GraphQL POST, but it's a read-only `{ me }` query — safe to retry, and
  // verifyJson opts every verify call into idempotent semantics.
  verify: (key) =>
    verifyJson(
      "https://backboard.railway.app/graphql/v2",
      {
        method: "POST",
        headers: jsonBearerHeaders(key),
        body: JSON.stringify({ query: "{ me { id email } }" }),
      },
      (body: { data?: { me?: { id?: string; email?: string } } }) => {
        const me = body.data?.me;
        if (!me?.id) return undefined;
        return { id: me.id, ...(me.email ? { email: me.email } : {}) };
      },
    ),
});
