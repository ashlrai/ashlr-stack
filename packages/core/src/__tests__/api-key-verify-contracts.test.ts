import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Provider, ProviderContext } from "../providers/_base.ts";
import { unverifiedCredentialDetail } from "../providers/_helpers.ts";
import { type Harness, setupFakePhantom } from "./_harness.ts";

/**
 * Behavior contracts for the `verify` step of api-key providers, observed only
 * through the public Provider surface: `login` (cached key in the vault) and
 * `healthcheck`. `api-key-providers.test.ts` hands `provision`/`materialize` a
 * pre-built auth, so it never reaches these verifiers.
 */

interface Spec {
  name: string;
  load: () => Promise<Provider>;
  secretName: string;
  key: string;
  /** Response body the real upstream returns for a valid key. */
  okBody: unknown;
  /** Response body that is 200 but does not identify an account. */
  emptyBody: unknown;
  identity: Record<string, string>;
  /** Does verification make an HTTP request? Firebase is structural only. */
  http: boolean;
  /** Expected request, when http. */
  request?: { url: string; method: string; authorization: string };
}

const SPECS: Spec[] = [
  {
    name: "railway",
    load: async () => (await import("../providers/railway.ts")).default,
    secretName: "RAILWAY_TOKEN",
    key: "rw-fake-token",
    okBody: { data: { me: { id: "u1", email: "me@example.com" } } },
    emptyBody: { data: { me: null } },
    identity: { id: "u1", email: "me@example.com" },
    http: true,
    request: {
      url: "https://backboard.railway.app/graphql/v2",
      method: "POST",
      authorization: "Bearer rw-fake-token",
    },
  },
  {
    name: "linear",
    load: async () => (await import("../providers/linear.ts")).default,
    secretName: "LINEAR_API_KEY",
    key: "lin_api_fake",
    okBody: { data: { viewer: { id: "v1", name: "Me", email: "me@example.com" } } },
    emptyBody: { data: {} },
    identity: { id: "v1", name: "Me", email: "me@example.com" },
    http: true,
    request: {
      url: "https://api.linear.app/graphql",
      method: "POST",
      // Linear personal keys are sent bare, not as a Bearer token.
      authorization: "lin_api_fake",
    },
  },
  {
    name: "stripe",
    load: async () => (await import("../providers/stripe.ts")).default,
    secretName: "STRIPE_SECRET_KEY",
    key: "sk_test_fake",
    // Only string fields survive into the identity.
    okBody: { id: "acct_1", type: "standard", charges_enabled: true, created: 1700000000 },
    emptyBody: null,
    identity: { id: "acct_1", type: "standard" },
    http: true,
    request: {
      url: "https://api.stripe.com/v1/account",
      method: "GET",
      authorization: "Bearer sk_test_fake",
    },
  },
  {
    name: "firebase",
    load: async () => (await import("../providers/firebase.ts")).default,
    secretName: "FIREBASE_SERVICE_ACCOUNT_JSON",
    key: JSON.stringify({
      type: "service_account",
      project_id: "my-proj",
      client_email: "bot@my-proj.iam.gserviceaccount.com",
      private_key: "not-a-real-key",
    }),
    okBody: undefined,
    emptyBody: undefined,
    identity: { project_id: "my-proj", client_email: "bot@my-proj.iam.gserviceaccount.com" },
    http: false,
  },
];

const ctx = (): ProviderContext => ({ cwd: process.cwd(), interactive: false, log: () => {} });

describe("api-key provider verify contracts", () => {
  let realFetch: typeof fetch;
  let h: Harness | undefined;
  let seen: Array<{ url: string; method: string; authorization: string | null }>;

  beforeEach(() => {
    realFetch = globalThis.fetch;
    seen = [];
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    h?.cleanup();
    h = undefined;
  });

  function respond(status: number, body: unknown): void {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.push({
        url: String(input),
        method: init?.method ?? "GET",
        authorization: headers.get("authorization"),
      });
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
  }
  function vaultWith(secrets: Record<string, string>): void {
    h = setupFakePhantom(secrets, { legacyHeadlessReveal: true });
  }

  for (const spec of SPECS) {
    describe(spec.name, () => {
      test("login accepts the stored key and returns the account identity", async () => {
        vaultWith({ [spec.secretName]: spec.key });
        if (spec.http) respond(200, spec.okBody);
        else globalThis.fetch = (() => Promise.reject(new Error("no network expected"))) as never;

        const auth = await (await spec.load()).login(ctx());

        expect(auth.token).toBe(spec.key);
        expect(auth.identity).toEqual(spec.identity);
        if (spec.request) {
          expect(seen).toEqual([
            {
              url: spec.request.url,
              method: spec.request.method,
              authorization: spec.request.authorization,
            },
          ]);
        }
      });

      test("healthcheck is ok for a valid key", async () => {
        vaultWith({ [spec.secretName]: spec.key });
        if (spec.http) respond(200, spec.okBody);

        const status = await (await spec.load()).healthcheck!(ctx(), {} as never);

        expect(status.kind).toBe("ok");
      });

      test("healthcheck reports a missing key without any request", async () => {
        vaultWith({});
        respond(200, spec.okBody);

        const status = await (await spec.load()).healthcheck!(ctx(), {} as never);

        expect(status).toEqual({ kind: "error", detail: `${spec.secretName} missing from vault` });
        expect(seen).toEqual([]);
      });

      if (spec.http) {
        test("a rejected key (401) fails login non-interactively and healthcheck reports it", async () => {
          vaultWith({ [spec.secretName]: spec.key });
          respond(401, { error: "unauthorized" });

          const provider = await spec.load();
          await expect(provider.login(ctx())).rejects.toMatchObject({
            code: `${spec.name.toUpperCase()}_AUTH_REQUIRED`,
          });
          expect(await provider.healthcheck!(ctx(), {} as never)).toEqual({
            kind: "error",
            detail: unverifiedCredentialDetail("key", spec.name, [spec.secretName]),
          });
        });

        test("a 200 that does not identify an account is not accepted", async () => {
          vaultWith({ [spec.secretName]: spec.key });
          respond(200, spec.emptyBody);

          const status = await (await spec.load()).healthcheck!(ctx(), {} as never);

          // Stripe accepts any 200 JSON object; null is the only non-account body.
          expect(status.kind).toBe("error");
        });

        test("a network failure is a rejected key, never a thrown error", async () => {
          vaultWith({ [spec.secretName]: spec.key });
          globalThis.fetch = (() => Promise.reject(new Error("offline"))) as never;

          const status = await (await spec.load()).healthcheck!(ctx(), {} as never);

          // The detail must not claim a rejection: it names both causes.
          expect(status).toEqual({
            kind: "error",
            detail: `key did not verify: ${spec.name} rejected it, or could not be reached. Retry when online; if it was revoked, run \`phantom remove ${spec.secretName}\` in your terminal, then \`stack login ${spec.name}\`.`,
          });
        });
      }
    });
  }

  describe("firebase structural verification", () => {
    const bad: Array<[string, string]> = [
      ["not JSON", "not-json"],
      ["a non-service-account credential", JSON.stringify({ type: "authorized_user" })],
      [
        "a service account without project_id",
        JSON.stringify({ type: "service_account", client_email: "a@b.c" }),
      ],
      [
        "a service account without client_email",
        JSON.stringify({ type: "service_account", project_id: "p" }),
      ],
    ];
    for (const [label, blob] of bad) {
      test(`rejects ${label}`, async () => {
        vaultWith({ FIREBASE_SERVICE_ACCOUNT_JSON: blob });
        const provider = (await import("../providers/firebase.ts")).default;

        expect(await provider.healthcheck!(ctx(), {} as never)).toEqual({
          kind: "error",
          detail: unverifiedCredentialDetail("key", "firebase", ["FIREBASE_SERVICE_ACCOUNT_JSON"]),
        });
        await expect(provider.login(ctx())).rejects.toMatchObject({
          code: "FIREBASE_AUTH_REQUIRED",
        });
      });
    }
  });
});
