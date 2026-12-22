import type { ServiceEntry } from "../config.ts";
import type {
  AuthHandle,
  HealthStatus,
  Materialized,
  McpServerEntry,
  Provider,
  ProviderCategory,
  ProviderContext,
  Resource,
} from "./_base.ts";
import { storeProviderSecret } from "./_credential-stage.ts";
import { credentialHealth, patLogin, verifyJson } from "./_helpers.ts";

/**
 * Factory for API-key-paste providers (OpenAI, Anthropic, xAI, DeepSeek, Resend,
 * PostHog-PAT, Upstash, Clerk, Railway, Fly). These providers don't provision
 * upstream resources — they just validate a pasted key and route it into the
 * Phantom vault under a canonical secret name.
 */

interface ApiKeyProviderSpec {
  name: string;
  displayName: string;
  category: ProviderCategory;
  docs: string;
  /** .env name for the key. Also the Phantom vault key. */
  secretName: string;
  /** Optional friendly instruction shown when prompting for the key. */
  howTo: string;
  /**
   * Verify the pasted key against the provider's API. Return an identity object
   * (e.g. org id, account email) on success, undefined on invalid.
   */
  verify(key: string): Promise<Record<string, string> | undefined>;
  /** Optional dashboard URL (used by `stack open`). */
  dashboard?: string;
  /** Optional MCP server entry to wire into .mcp.json. */
  mcp?: McpServerEntry;
  /**
   * Optional health check. Defaults to re-running `verify` against the stored
   * secret, which is the right call for stateless API keys.
   */
  healthcheck?: (ctx: ProviderContext, entry: ServiceEntry) => Promise<HealthStatus>;
}

/**
 * Shared `verify` body for providers whose key check is a GET returning a
 * list under `listKey` (default `{ data: [...] }`) — the identity is the entry
 * count under `countKey` (e.g. `{ models: "12" }`). Any transport error,
 * non-2xx or non-JSON body is an unverifiable key, not an exception.
 */
export function verifyListCount(
  url: string,
  headers: Record<string, string>,
  countKey: string,
  listKey = "data",
): Promise<Record<string, string> | undefined> {
  return verifyJson(url, { headers }, (body: Record<string, { length?: number } | undefined>) => ({
    [countKey]: String(body[listKey]?.length ?? 0),
  }));
}

export function makeApiKeyProvider(spec: ApiKeyProviderSpec): Provider {
  return {
    name: spec.name,
    displayName: spec.displayName,
    category: spec.category,
    authKind: "api_key",
    docs: spec.docs,

    login(ctx: ProviderContext): Promise<AuthHandle> {
      return patLogin(ctx, spec, {
        secretName: spec.secretName,
        verify: spec.verify,
        prompt: { message: `Paste your ${spec.displayName} API key`, howTo: spec.howTo },
        messages: {
          cachedInvalid: `Cached ${spec.displayName} key invalid; re-entering.`,
          required: `${spec.displayName}: no valid key in vault and session is non-interactive.`,
          empty: `No ${spec.displayName} key was entered.`,
          invalid: `${spec.displayName} rejected that key.`,
        },
      });
    },

    async provision(_ctx, auth, opts): Promise<Resource> {
      const id = opts.existingResourceId ?? auth.identity?.id ?? auth.identity?.org_id ?? "default";
      return {
        id,
        displayName:
          (auth.identity?.name as string | undefined) ??
          (auth.identity?.email as string | undefined) ??
          spec.displayName,
        meta: auth.identity,
      };
    },

    async materialize(ctx, _resource, auth): Promise<Materialized> {
      await storeProviderSecret(ctx, spec.secretName, auth.token);
      return {
        secrets: { [spec.secretName]: auth.token },
        ...(spec.mcp ? { mcp: spec.mcp } : {}),
      };
    },

    async healthcheck(ctx, entry) {
      return spec.healthcheck
        ? spec.healthcheck(ctx, entry)
        : credentialHealth(ctx, spec.name, spec.secretName, spec.verify, "key");
    },

    dashboardUrl() {
      return spec.dashboard ?? "";
    },
  };
}
