import type { ServiceEntry } from "../config.ts";
import { StackError, apiError } from "../errors.ts";
import { fetchWithRetry, responseReason } from "../http.ts";
import type {
  AuthHandle,
  HealthStatus,
  Materialized,
  Provider,
  ProviderContext,
  ProvisionOpts,
  Resource,
} from "./_base.ts";
import {
  bearerHeaders,
  deleteUpstreamResource,
  generatedResourceName,
  httpHealthDetail,
  jsonBearerHeaders,
  noResourceDetail,
  patLogin,
  stringFields,
  tryRevealSecret,
  verifyJson,
} from "./_helpers.ts";

/**
 * Turso — LibSQL-backed edge database. v1 uses a user-created Platform API
 * token (https://app.turso.tech/settings/api-tokens). Provision creates a new
 * database; materialize surfaces the URL + an auto-issued auth token.
 *
 * API reference: https://docs.turso.tech/api-reference/introduction
 */

const API = "https://api.turso.tech/v1";
const PLATFORM_TOKEN_SECRET = "TURSO_PLATFORM_TOKEN";

const turso: Provider = {
  name: "turso",
  displayName: "Turso",
  category: "database",
  authKind: "pat",
  docs: "https://docs.turso.tech",

  async login(ctx: ProviderContext): Promise<AuthHandle> {
    return patLogin(ctx, turso, {
      secretName: PLATFORM_TOKEN_SECRET,
      verify: fetchIdentity,
      prompt: {
        message: "Paste your Turso Platform API token",
        howTo: "Create a Platform API token at https://app.turso.tech/settings/api-tokens",
      },
      messages: {
        cachedInvalid: "Cached Turso token invalid.",
        required: "No valid Turso token in vault.",
        invalid: "Turso rejected that token.",
      },
    });
  },

  async provision(ctx, auth, opts: ProvisionOpts): Promise<Resource> {
    if (opts.existingResourceId) {
      // Adopting a database needs no organization lookup, and a bare name has no org to adopt from.
      const [existingOrg, dbName] = opts.existingResourceId.split("/");
      if (!existingOrg || !dbName) {
        throw new StackError(
          "TURSO_RESOURCE_ID_INVALID",
          `Turso database ids look like <organization>/<database>; got "${opts.existingResourceId}".`,
        );
      }
      return {
        id: opts.existingResourceId,
        displayName: dbName,
        meta: { org_slug: existingOrg, db_name: dbName },
      };
    }
    const orgs = await fetchOrganizations(auth.token);
    if (orgs.length === 0)
      throw new StackError("TURSO_NO_ORGS", "The Turso token cannot see any organization.");
    const orgSlug = (opts.hints?.orgSlug as string | undefined) ?? orgs[0].slug;
    const dbName = generatedResourceName();
    const group = (opts.hints?.group as string | undefined) ?? "default";
    const res = await fetchWithRetry(`${API}/organizations/${orgSlug}/databases`, {
      method: "POST",
      headers: jsonBearerHeaders(auth.token),
      body: JSON.stringify({ name: dbName, group }),
    });
    if (!res.ok)
      throw apiError(
        "TURSO_CREATE_FAILED",
        `Turso refused to create database ${dbName}`,
        res.status,
        await responseReason(res),
      );
    const body = (await res.json()) as { database: { Name: string; Hostname: string } };
    ctx.log({ level: "info", msg: `Created Turso DB ${body.database.Name}.` });
    return {
      id: `${orgSlug}/${body.database.Name}`,
      displayName: body.database.Name,
      meta: {
        org_slug: orgSlug,
        db_name: body.database.Name,
        hostname: body.database.Hostname,
      },
    };
  },

  async materialize(_ctx, resource, auth): Promise<Materialized> {
    const [orgSlug, dbName] = resource.id.split("/");
    const dbToken = await mintDbToken(auth.token, orgSlug, dbName);
    const hostname =
      (resource.meta?.hostname as string | undefined) ?? `${dbName}-${orgSlug}.turso.io`;
    const libsqlUrl = `libsql://${hostname}`;
    return {
      secrets: {
        TURSO_DATABASE_URL: libsqlUrl,
        TURSO_AUTH_TOKEN: dbToken,
        TURSO_PLATFORM_TOKEN: auth.token,
      },
      urls: { dashboard: `https://app.turso.tech/${orgSlug}/databases/${dbName}` },
    };
  },

  async healthcheck(ctx, entry: ServiceEntry): Promise<HealthStatus> {
    const token = await tryRevealSecret(PLATFORM_TOKEN_SECRET, ctx);
    if (!token) return { kind: "error", detail: `${PLATFORM_TOKEN_SECRET} missing from vault` };
    if (!entry.resource_id)
      return { kind: "warn", detail: noResourceDetail("turso", "<org-slug>/<database>") };
    const [orgSlug, dbName] = entry.resource_id.split("/");
    const start = Date.now();
    // Idempotent GET — healthcheck loops on this.
    const res = await fetchWithRetry(`${API}/organizations/${orgSlug}/databases/${dbName}`, {
      headers: bearerHeaders(token),
    });
    const latencyMs = Date.now() - start;
    return res.ok
      ? { kind: "ok", latencyMs }
      : { kind: "error", detail: httpHealthDetail(res.status, "turso", entry.resource_id) };
  },

  dashboardUrl(entry: ServiceEntry): string {
    if (!entry.resource_id) return "https://app.turso.tech";
    const [orgSlug, dbName] = entry.resource_id.split("/");
    return `https://app.turso.tech/${orgSlug}/databases/${dbName}`;
  },

  async deprovision(_ctx: ProviderContext, auth: AuthHandle, resourceId: string): Promise<void> {
    // Retain the original org/db selector; extra segments remain a separate routing risk.
    const [orgSlug, dbName] = resourceId.split("/");
    if (!orgSlug || !dbName) {
      throw new StackError(
        "TURSO_DELETE_ID_INVALID",
        "Turso resource deletion requires an organization and database.",
      );
    }
    // Admit documented HTTP200 completion or HTTP404 absence; other statuses remain unconfirmed.
    // https://docs.turso.tech/api-reference/databases/delete
    await deleteUpstreamResource(
      `${API}/organizations/${orgSlug}/databases/${dbName}`,
      bearerHeaders(auth.token),
      turso,
      (status) => status === 200 || status === 404,
      "Turso refused to delete the database",
    );
  },
};

export default turso;

function fetchIdentity(token: string): Promise<Record<string, string> | undefined> {
  return verifyJson(`${API}/auth/validate`, { headers: bearerHeaders(token) }, stringFields);
}

async function fetchOrganizations(token: string): Promise<Array<{ slug: string; name: string }>> {
  // Idempotent GET — retry transient 429/5xx.
  const res = await fetchWithRetry(`${API}/organizations`, {
    headers: bearerHeaders(token),
  });
  if (!res.ok) return [];
  return (await res.json()) as Array<{ slug: string; name: string }>;
}

async function mintDbToken(
  platformToken: string,
  orgSlug: string,
  dbName: string,
): Promise<string> {
  const res = await fetch(`${API}/organizations/${orgSlug}/databases/${dbName}/auth/tokens`, {
    method: "POST",
    headers: jsonBearerHeaders(platformToken),
    body: JSON.stringify({ expiration: "never", authorization: "full-access" }),
  });
  if (!res.ok)
    throw apiError(
      "TURSO_TOKEN_FAILED",
      `Turso refused to issue an access token for database ${dbName}`,
      res.status,
      await responseReason(res),
    );
  const body = (await res.json()) as { jwt: string };
  return body.jwt;
}
