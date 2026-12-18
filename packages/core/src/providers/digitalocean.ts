import { makeApiKeyProvider } from "./_api-key.ts";
import { bearerHeaders, verifyJson } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "digitalocean",
  displayName: "DigitalOcean",
  category: "cloud",
  docs: "https://docs.digitalocean.com/reference/api/api-reference/",
  secretName: "DIGITALOCEAN_TOKEN",
  howTo: "Create a personal access token at https://cloud.digitalocean.com/account/api/tokens.",
  dashboard: "https://cloud.digitalocean.com",
  verify: (key) =>
    verifyJson(
      "https://api.digitalocean.com/v2/account",
      { headers: bearerHeaders(key, { Accept: "application/json" }) },
      (body: { account?: { email?: string; uuid?: string } }) => ({
        email: body.account?.email ?? "",
        uuid: body.account?.uuid ?? "",
      }),
    ),
});
