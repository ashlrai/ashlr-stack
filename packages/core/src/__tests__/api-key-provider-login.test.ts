import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Provider, ProviderContext } from "../providers/_base.ts";
import { type Harness, readVault, setupFakePhantom } from "./_harness.ts";

/**
 * `stack add <provider>` contract for the API-key-paste providers whose key
 * check had no test: the pasted key is verified against the provider's own
 * API (or shape-checked when there is none), stored in the vault only when it
 * verifies, and refused with `<NAME>_AUTH_INVALID` otherwise. The key travels
 * in a header, never in the URL.
 */

// Each login spawns the fake Phantom a few times; slow on a loaded runner.
setDefaultTimeout(30_000);

interface HttpCase {
  name: string;
  secret: string;
  key?: string;
  /** Host the verify request must go to. */
  host: string;
  /** The Authorization-style header the key must arrive in. */
  header: [name: string, value: (key: string) => string];
  /** A 200 body for a valid key, and the identity login returns for it. */
  body: unknown;
  identity: Record<string, string>;
  /** A 200 body that does not identify an account; omit when any 200 verifies. */
  unusable?: unknown;
}

const bearer = (key: string) => `Bearer ${key}`;

const HTTP_CASES: HttpCase[] = [
  {
    name: "railway",
    secret: "RAILWAY_TOKEN",
    host: "backboard.railway.app",
    header: ["authorization", bearer],
    body: { data: { me: { id: "usr_1", email: "dev@example.com" } } },
    identity: { id: "usr_1", email: "dev@example.com" },
    unusable: { data: { me: null } },
  },
  {
    name: "linear",
    secret: "LINEAR_API_KEY",
    host: "api.linear.app",
    header: ["authorization", (key) => key],
    body: { data: { viewer: { id: "v_1", name: "Dev", email: "dev@example.com" } } },
    identity: { id: "v_1", name: "Dev", email: "dev@example.com" },
    unusable: { errors: [{ message: "bad" }] },
  },
  {
    name: "stripe",
    secret: "STRIPE_SECRET_KEY",
    host: "api.stripe.com",
    header: ["authorization", bearer],
    // Only string fields become identity; nested and boolean fields drop.
    body: { id: "acct_1", object: "account", charges_enabled: true, settings: {} },
    identity: { id: "acct_1", object: "account" },
    unusable: "<html>not json</html>",
  },
  {
    name: "braintrust",
    secret: "BRAINTRUST_API_KEY",
    host: "api.braintrust.dev",
    header: ["authorization", bearer],
    body: { objects: [{ id: "org_1", name: "Acme" }] },
    identity: { id: "org_1", name: "Acme" },
    unusable: { objects: [] },
  },
  {
    name: "postmark",
    secret: "POSTMARK_ACCOUNT_TOKEN",
    host: "api.postmarkapp.com",
    header: ["x-postmark-account-token", (key) => key],
    body: { Servers: [{ ID: 1 }, { ID: 2 }] },
    identity: { servers: "2" },
    unusable: "<html>not json</html>",
  },
  {
    name: "render",
    secret: "RENDER_API_KEY",
    host: "api.render.com",
    header: ["authorization", bearer],
    body: [{ owner: { id: "own_1", name: "Acme" } }],
    identity: { id: "own_1", name: "Acme" },
    unusable: [],
  },
  {
    name: "replicate",
    secret: "REPLICATE_API_TOKEN",
    host: "api.replicate.com",
    header: ["authorization", bearer],
    body: { username: "dev", type: "user" },
    identity: { username: "dev", type: "user" },
    unusable: {},
  },
  {
    name: "fly",
    secret: "FLY_API_TOKEN",
    host: "api.machines.dev",
    header: ["authorization", bearer],
    body: { apps: [{ name: "web" }] },
    identity: { apps: "1" },
    unusable: "<html>not json</html>",
  },
  {
    name: "mailgun",
    secret: "MAILGUN_API_KEY",
    host: "api.mailgun.net",
    header: ["authorization", (key) => `Basic ${btoa(`api:${key}`)}`],
    body: { items: [{ name: "mg.example.com" }] },
    identity: { domains: "1" },
    unusable: "<html>not json</html>",
  },
  {
    name: "sendgrid",
    secret: "SENDGRID_API_KEY",
    host: "api.sendgrid.com",
    header: ["authorization", bearer],
    body: { scopes: ["mail.send", "user.profile.read"] },
    identity: { scopes: "2" },
    unusable: "<html>not json</html>",
  },
  {
    name: "upstash",
    secret: "UPSTASH_MANAGEMENT_TOKEN",
    // Pasted as email:token, sent as HTTP Basic credentials.
    key: "dev@example.com:mgmt-token",
    host: "api.upstash.com",
    header: ["authorization", (key) => `Basic ${btoa(key)}`],
    body: [{ database_id: "a" }, { database_id: "b" }],
    identity: { databases: "2" },
    unusable: "<html>not json</html>",
  },
  {
    name: "clerk",
    secret: "CLERK_SECRET_KEY",
    host: "api.clerk.com",
    header: ["authorization", bearer],
    body: { keys: [] },
    identity: { verified: "true" },
  },
  {
    name: "posthog",
    secret: "POSTHOG_PERSONAL_API_KEY",
    host: "app.posthog.com",
    header: ["authorization", bearer],
    body: { results: [{ id: 1, name: "Default" }] },
    identity: { projects: "1" },
    unusable: "<html>not json</html>",
  },
];

interface ShapeCase {
  name: string;
  secret: string;
  valid: string;
  identity: Record<string, string>;
  invalid: string[];
}

/** Providers with no lightweight verify endpoint: the key is shape-checked offline. */
const SHAPE_CASES: ShapeCase[] = [
  {
    name: "convex",
    secret: "CONVEX_DEPLOY_KEY",
    valid: "prod:acme:web|tok123",
    identity: { environment: "prod", team: "acme", project: "web" },
    invalid: ["tok123", "prod:acme|tok123", "prod:acme:web"],
  },
  {
    name: "modal",
    secret: "MODAL_TOKEN",
    valid: "ak-abc:as-secret",
    identity: { token_id: "ak-abc" },
    invalid: ["ak-abc", "xx-abc:secret", "ak-abc:"],
  },
  {
    name: "firebase",
    secret: "FIREBASE_SERVICE_ACCOUNT_JSON",
    valid: JSON.stringify({
      type: "service_account",
      project_id: "acme-prod",
      client_email: "svc@acme-prod.iam.gserviceaccount.com",
    }),
    identity: {
      project_id: "acme-prod",
      client_email: "svc@acme-prod.iam.gserviceaccount.com",
    },
    invalid: ["not json", JSON.stringify({ type: "user", project_id: "x", client_email: "y" })],
  },
];

describe("API-key provider login", () => {
  let h: Harness;
  let realFetch: typeof fetch;
  let calls: Array<{ url: string; headers: Headers }>;

  beforeEach(() => {
    h = setupFakePhantom();
    realFetch = globalThis.fetch;
    calls = [];
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    h.cleanup();
  });

  function respond(status: number, body: unknown): void {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers) });
      const text = typeof body === "string" ? body : JSON.stringify(body);
      return new Response(text, { status });
    }) as typeof fetch;
  }

  /** An interactive `stack add` session where the user pastes `key`. */
  function pasting(key: string): ProviderContext {
    return {
      cwd: h.dir,
      interactive: true,
      log: () => {},
      prompt: async () => key,
    };
  }

  async function load(name: string): Promise<Provider> {
    return (await import(`../providers/${name}.ts`)).default as Provider;
  }

  for (const c of HTTP_CASES) {
    const key = c.key ?? `${c.name}-test-key-123`;

    describe(c.name, () => {
      test("a verified key is stored and returns the account identity", async () => {
        respond(200, c.body);
        const provider = await load(c.name);
        expect(provider.authKind).toBe("api_key");

        const auth = await provider.login(pasting(key));
        expect(auth).toEqual({ token: key, identity: c.identity });
        expect((await readVault(h.dir))[c.secret]).toBe(key);

        expect(calls).toHaveLength(1);
        const url = new URL(calls[0].url);
        expect(url.protocol).toBe("https:");
        expect(url.host).toBe(c.host);
        expect(calls[0].url).not.toContain(key);
        expect(calls[0].headers.get(c.header[0])).toBe(c.header[1](key));
      });

      test("a rejected key is refused and never stored", async () => {
        respond(401, { error: "unauthorized" });
        const provider = await load(c.name);
        await expect(provider.login(pasting(key))).rejects.toMatchObject({
          code: `${c.name.toUpperCase()}_AUTH_INVALID`,
        });
        expect((await readVault(h.dir))[c.secret]).toBeUndefined();
        // 401 is final: the key check does not retry it.
        expect(calls).toHaveLength(1);
      });

      if (c.unusable !== undefined) {
        const unusable = c.unusable;
        test("a 200 that does not identify an account is refused", async () => {
          respond(200, unusable);
          const provider = await load(c.name);
          await expect(provider.login(pasting(key))).rejects.toMatchObject({
            code: `${c.name.toUpperCase()}_AUTH_INVALID`,
          });
          expect((await readVault(h.dir))[c.secret]).toBeUndefined();
        });
      }
    });
  }

  for (const c of SHAPE_CASES) {
    describe(c.name, () => {
      test("a well-formed key is stored without any network call", async () => {
        respond(500, "should not be called");
        const provider = await load(c.name);
        const auth = await provider.login(pasting(c.valid));
        expect(auth).toEqual({ token: c.valid, identity: c.identity });
        expect((await readVault(h.dir))[c.secret]).toBe(c.valid);
        expect(calls).toHaveLength(0);
      });

      test("a malformed key is refused and never stored", async () => {
        respond(500, "should not be called");
        const provider = await load(c.name);
        for (const bad of c.invalid) {
          await expect(provider.login(pasting(bad))).rejects.toMatchObject({
            code: `${c.name.toUpperCase()}_AUTH_INVALID`,
          });
        }
        expect((await readVault(h.dir))[c.secret]).toBeUndefined();
        expect(calls).toHaveLength(0);
      });
    });
  }

  test("an empty paste is refused before any key check", async () => {
    respond(500, "should not be called");
    const provider = await load("stripe");
    await expect(provider.login(pasting("   "))).rejects.toMatchObject({
      code: "STRIPE_AUTH_REQUIRED",
    });
    expect(calls).toHaveLength(0);
  });

  test("a non-interactive session with an empty vault asks for a key instead of prompting", async () => {
    respond(500, "should not be called");
    const provider = await load("render");
    let prompted = false;
    const ctx: ProviderContext = {
      cwd: h.dir,
      interactive: false,
      log: () => {},
      prompt: async () => {
        prompted = true;
        return "unused";
      },
    };
    await expect(provider.login(ctx)).rejects.toMatchObject({ code: "RENDER_AUTH_REQUIRED" });
    expect(prompted).toBe(false);
  });
});
