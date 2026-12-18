import { makeApiKeyProvider, verifyListCount } from "./_api-key.ts";
import { bearerHeaders } from "./_helpers.ts";

export default makeApiKeyProvider({
  name: "resend",
  displayName: "Resend",
  category: "email",
  docs: "https://resend.com/docs",
  secretName: "RESEND_API_KEY",
  howTo: "Create a key at https://resend.com/api-keys",
  dashboard: "https://resend.com",
  verify: (key) => verifyListCount("https://api.resend.com/domains", bearerHeaders(key), "domains"),
});
