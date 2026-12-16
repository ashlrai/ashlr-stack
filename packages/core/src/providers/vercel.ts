import type { ServiceEntry } from "../config.ts";
import { StackError } from "../errors.ts";
import { fetchWithRetry } from "../http.ts";
import type {
  AuthHandle,
  HealthStatus,
  Materialized,
  Provider,
  ProviderContext,
  ProvisionOpts,
  Resource,
} from "./_base.ts";
import { acceptVerifiedExisting, storeProviderSecret } from "./_credential-stage.ts";
import { promptSecret, tryRevealSecret } from "./_helpers.ts";

/**
 * Vercel provider.
 *
 * v1 takes a personal access token (users create one at
 * https://vercel.com/account/tokens). Provision either creates a new project
 * or attaches to an existing one by id. Materialize stores the token + links
 * the project for future `stack sync --platform vercel` calls.
 */

const API = "https://api.vercel.com";
const TOKEN_SECRET = "VERCEL_TOKEN";

const vercel: Provider = {
  name: "vercel",
  displayName: "Vercel",
  category: "deploy",
  authKind: "pat",
  docs: "https://vercel.com/docs/rest-api",

  async login(ctx: ProviderContext): Promise<AuthHandle> {
    const cached = await tryRevealSecret(TOKEN_SECRET, ctx);
    if (cached) {
      const identity = await fetchUser(cached);
      if (identity) {
        acceptVerifiedExisting(ctx, TOKEN_SECRET, cached);
        return { token: cached, identity };
      }
      ctx.log({ level: "warn", msg: "Cached Vercel token invalid; re-entering." });
    }
    if (!ctx.interactive)
      throw new StackError("VERCEL_AUTH_REQUIRED", "No valid Vercel token in vault.");
    const token = await promptSecret(ctx, {
      message: "Paste your Vercel token",
      howTo: "Create a Vercel token at https://vercel.com/account/tokens",
    });
    const identity = await fetchUser(token);
    if (!identity) throw new StackError("VERCEL_AUTH_INVALID", "Vercel rejected that token.");
    await storeProviderSecret(ctx, TOKEN_SECRET, token);
    return { token, identity };
  },

  async provision(ctx, auth, opts: ProvisionOpts): Promise<Resource> {
    if (opts.existingResourceId !== undefined) {
      const found = await fetchProject(auth.token, opts.existingResourceId);
      if ("status" in found)
        throw found.status === 404
          ? new StackError(
              "VERCEL_PROJECT_NOT_FOUND",
              `No Vercel project ${opts.existingResourceId}.`,
            )
          : new StackError(
              "VERCEL_API_ERROR",
              `Vercel refused to read project ${opts.existingResourceId} (HTTP ${found.status}).`,
            );
      return { id: found.project.id, displayName: found.project.name };
    }
    const name = `stack-${Date.now().toString(36)}`;
    const res = await fetchWithRetry(`${API}/v11/projects`, {
      method: "POST",
      headers: authHeaders(auth.token),
      body: JSON.stringify({ name, framework: null }),
    });
    if (!res.ok) {
      throw new StackError(
        "VERCEL_CREATE_FAILED",
        `Vercel project creation failed (HTTP ${res.status}).`,
      );
    }
    const project = (await res.json()) as { id: string; name: string };
    ctx.log({ level: "info", msg: `Vercel project ${project.name} created.` });
    return { id: project.id, displayName: project.name };
  },

  async materialize(ctx, resource, auth): Promise<Materialized> {
    return {
      secrets: { [TOKEN_SECRET]: auth.token },
      urls: {
        project: `https://vercel.com/dashboard/${resource.id}`,
      },
    };
  },

  async healthcheck(ctx, entry: ServiceEntry): Promise<HealthStatus> {
    const token = await tryRevealSecret(TOKEN_SECRET, ctx);
    if (!token) return { kind: "error", detail: `${TOKEN_SECRET} missing from vault` };
    if (!entry.resource_id) return { kind: "warn", detail: "no resource_id" };
    const start = Date.now();
    const found = await fetchProject(token, entry.resource_id);
    const latencyMs = Date.now() - start;
    if ("project" in found) return { kind: "ok", latencyMs };
    // A revoked token (401/403) is not a missing project; report what happened.
    return {
      kind: "error",
      detail: found.status === 404 ? "project not found" : `HTTP ${found.status}`,
    };
  },

  dashboardUrl(entry: ServiceEntry): string {
    return entry.resource_id
      ? `https://vercel.com/dashboard/${entry.resource_id}`
      : "https://vercel.com/dashboard";
  },

  async deprovision(_ctx: ProviderContext, auth: AuthHandle, resourceId: string): Promise<void> {
    const url = projectUrl(resourceId);
    let res: Response;
    try {
      res = await fetch(url, {
        method: "DELETE",
        headers: authHeaders(auth.token),
      });
    } catch {
      throw new StackError(
        "VERCEL_DELETE_UNCONFIRMED",
        "Vercel resource deletion could not be confirmed.",
      );
    }
    // Admit only documented completion statuses; other 2xx/404 are unconfirmed.
    // https://vercel.com/docs/rest-api/projects/delete-a-project
    if (res.status === 204) return;
    throw new StackError(
      "VERCEL_DELETE_FAILED",
      `Vercel resource deletion failed (HTTP ${res.status}).`,
    );
  },
};

export default vercel;

function authHeaders(token: string): NonNullable<RequestInit["headers"]> {
  return { Authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function fetchUser(token: string): Promise<Record<string, string> | undefined> {
  try {
    // Idempotent GET — retry transient failures during login validation + healthcheck.
    const res = await fetchWithRetry(`${API}/v2/user`, { headers: authHeaders(token) });
    if (!res.ok) return undefined;
    const body = (await res.json()) as {
      user?: { uid?: string; email?: string; username?: string };
    };
    if (!body.user) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(body.user)) if (typeof v === "string") out[k] = v;
    return out;
  } catch {
    return undefined;
  }
}

function projectUrl(idOrName: string): string {
  // URL parsers normalize standalone dot segments even after encodeURIComponent.
  if (!idOrName.trim() || idOrName === "." || idOrName === "..") {
    throw new StackError("VERCEL_BAD_RESOURCE_ID", "A Vercel project id or name is required.");
  }
  return `${API}/v9/projects/${encodeURIComponent(idOrName)}`;
}

async function fetchProject(
  token: string,
  idOrName: string,
): Promise<{ project: { id: string; name: string } } | { status: number }> {
  const res = await fetchWithRetry(projectUrl(idOrName), { headers: authHeaders(token) });
  if (!res.ok) return { status: res.status };
  return { project: (await res.json()) as { id: string; name: string } };
}
