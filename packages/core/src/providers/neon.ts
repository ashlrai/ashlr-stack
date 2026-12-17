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
  patLogin,
  stringFields,
  tryRevealSecret,
} from "./_helpers.ts";

/**
 * Neon — serverless Postgres. v1 uses a Neon API key (users create one at
 * https://console.neon.tech/app/settings/api-keys). Provision creates a new
 * project (and thus a default branch + database + role), materialize returns
 * the connection string.
 *
 * API reference: https://api-docs.neon.tech/reference/getting-started-with-neon-api
 */

const API = "https://console.neon.tech/api/v2";
const TOKEN_SECRET = "NEON_API_KEY";

const neon: Provider = {
  name: "neon",
  displayName: "Neon",
  category: "database",
  authKind: "pat",
  docs: "https://neon.tech/docs/reference/api-reference",

  async login(ctx: ProviderContext): Promise<AuthHandle> {
    return patLogin(ctx, neon, {
      secretName: TOKEN_SECRET,
      verify: fetchIdentity,
      prompt: {
        message: "Paste your Neon API key",
        howTo: "Create a Neon API key at https://console.neon.tech/app/settings/api-keys",
      },
      messages: {
        cachedInvalid: "Cached Neon key invalid; re-entering.",
        required: "No valid Neon API key in vault.",
        invalid: "Neon rejected that API key.",
      },
    });
  },

  async provision(_ctx, auth, opts: ProvisionOpts): Promise<Resource> {
    if (opts.existingResourceId) {
      const project = await fetchProject(auth.token, opts.existingResourceId);
      if (!project)
        throw new StackError(
          "NEON_PROJECT_NOT_FOUND",
          `No Neon project ${opts.existingResourceId}.`,
        );
      return toResource(project);
    }
    const name = generatedResourceName();
    const region = (opts.hints?.region as string | undefined) ?? "aws-us-east-2";
    const res = await fetchWithRetry(`${API}/projects`, {
      method: "POST",
      headers: authHeaders(auth.token),
      body: JSON.stringify({ project: { name, region_id: region } }),
    });
    if (!res.ok)
      throw apiError(
        "NEON_CREATE_FAILED",
        "Neon refused to create the project",
        res.status,
        await responseReason(res),
      );
    const body = (await res.json()) as {
      project: NeonProject;
      connection_uris?: Array<{ connection_uri: string }>;
    };
    // Return the created resource before any vault write. materialize() obtains
    // its fresh URI from the API; the pipeline owns persistence and rollback.
    return toResource(body.project);
  },

  async materialize(_ctx, resource, auth): Promise<Materialized> {
    // Always fetch the connection URI from the API — the vault's DATABASE_URL
    // is a generic key that may belong to another project or another provider.
    // Don't trust it as a cache here.
    const connectionUri = await fetchConnectionUri(auth.token, resource.id);
    if (!connectionUri)
      throw new StackError(
        "NEON_CONNECTION_UNAVAILABLE",
        `Couldn't obtain a connection string for Neon project ${resource.id}.`,
      );
    return {
      secrets: {
        NEON_API_KEY: auth.token,
        DATABASE_URL: connectionUri,
      },
      urls: { dashboard: `https://console.neon.tech/app/projects/${resource.id}` },
    };
  },

  async healthcheck(ctx, entry: ServiceEntry): Promise<HealthStatus> {
    const token = await tryRevealSecret(TOKEN_SECRET, ctx);
    if (!token) return { kind: "error", detail: `${TOKEN_SECRET} missing from vault` };
    if (!entry.resource_id) return { kind: "warn", detail: "no resource_id" };
    const start = Date.now();
    const project = await fetchProject(token, entry.resource_id);
    const latencyMs = Date.now() - start;
    return project ? { kind: "ok", latencyMs } : { kind: "error", detail: "project not found" };
  },

  dashboardUrl(entry: ServiceEntry): string {
    return entry.resource_id
      ? `https://console.neon.tech/app/projects/${entry.resource_id}`
      : "https://console.neon.tech";
  },

  async deprovision(_ctx: ProviderContext, auth: AuthHandle, resourceId: string): Promise<void> {
    await deleteUpstreamResource(
      `${API}/projects/${resourceId}`,
      authHeaders(auth.token),
      neon,
      (status) => status === 404 || (status >= 200 && status < 300),
      "Neon refused to delete the project",
    );
  },
};

export default neon;

interface NeonProject {
  id: string;
  name: string;
  region_id: string;
}

function authHeaders(token: string): NonNullable<RequestInit["headers"]> {
  return bearerHeaders(token, {
    "content-type": "application/json",
    Accept: "application/json",
  });
}

async function fetchIdentity(token: string): Promise<Record<string, string> | undefined> {
  try {
    // Idempotent GET — retry transient failures so a flaky Neon console
    // gateway doesn't force the user to re-paste their API key.
    const res = await fetchWithRetry(`${API}/users/me`, { headers: authHeaders(token) });
    if (!res.ok) return undefined;
    const body = (await res.json()) as Record<string, unknown>;
    return stringFields(body);
  } catch {
    return undefined;
  }
}

async function fetchProject(token: string, id: string): Promise<NeonProject | undefined> {
  // Idempotent GET — healthcheck + doctor both call this on every loop.
  const res = await fetchWithRetry(`${API}/projects/${id}`, { headers: authHeaders(token) });
  if (res.status === 404) return undefined;
  if (!res.ok) return undefined;
  const body = (await res.json()) as { project: NeonProject };
  return body.project;
}

async function fetchConnectionUri(token: string, projectId: string): Promise<string | undefined> {
  // Idempotent GET — retry transient failures so healthcheck + materialize
  // don't flap on a single flaky Neon gateway response.
  const res = await fetchWithRetry(`${API}/projects/${projectId}/connection_uri`, {
    headers: authHeaders(token),
  });
  if (!res.ok) return undefined;
  const body = (await res.json()) as { uri?: string };
  return body.uri;
}

function toResource(project: NeonProject): Resource {
  return { id: project.id, displayName: project.name, region: project.region_id };
}
