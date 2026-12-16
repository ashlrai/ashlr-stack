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
 * Sentry — error tracking. v1 uses an Auth Token (users create one at
 * https://sentry.io/settings/account/api/auth-tokens/ with scope `project:write`
 * `org:read`). Provision attaches to an existing project by slug; we don't
 * auto-create in v1 because Sentry projects require a platform choice.
 *
 * API reference: https://docs.sentry.io/api/
 */

const API = "https://sentry.io/api/0";
const TOKEN_SECRET = "SENTRY_AUTH_TOKEN";

const sentry: Provider = {
  name: "sentry",
  displayName: "Sentry",
  category: "errors",
  authKind: "pat",
  docs: "https://docs.sentry.io/api/",

  async login(ctx: ProviderContext): Promise<AuthHandle> {
    const cached = await tryRevealSecret(TOKEN_SECRET, ctx);
    if (cached) {
      const identity = await fetchIdentity(cached);
      if (identity) {
        acceptVerifiedExisting(ctx, TOKEN_SECRET, cached);
        return { token: cached, identity };
      }
      ctx.log({ level: "warn", msg: "Cached Sentry token invalid." });
    }
    if (!ctx.interactive) throw new StackError("SENTRY_AUTH_REQUIRED", "No valid Sentry token.");
    const token = await promptSecret(ctx, {
      message: "Paste your Sentry Auth Token",
      howTo:
        "Create a Sentry Auth Token at https://sentry.io/settings/account/api/auth-tokens/ (scopes: project:write, org:read)",
    });
    const identity = await fetchIdentity(token);
    if (!identity) throw new StackError("SENTRY_AUTH_INVALID", "Sentry rejected that token.");
    await storeProviderSecret(ctx, TOKEN_SECRET, token);
    return { token, identity };
  },

  async provision(ctx, auth, opts: ProvisionOpts): Promise<Resource> {
    if (opts.existingResourceId) {
      const ref = parseResourceId(opts.existingResourceId);
      if (!ref)
        throw new StackError(
          "SENTRY_BAD_RESOURCE_ID",
          "Sentry resource id must be `org-slug/project-slug`.",
        );
      return { id: opts.existingResourceId, displayName: ref.projectSlug };
    }

    const orgs = await fetchOrgs(auth.token);
    if (orgs.length === 0)
      throw new StackError("SENTRY_NO_ORGS", "No Sentry organizations accessible by this token.");
    const orgSlug = orgs[0].slug;
    const projects = await fetchProjects(auth.token, orgSlug);
    if (projects.length === 0)
      throw new StackError(
        "SENTRY_NO_PROJECTS",
        `Org ${orgSlug} has no Sentry projects yet. Create one in the dashboard, then retry with --use ${orgSlug}/<slug>.`,
      );
    const project = projects[0];
    ctx.log({
      level: "info",
      msg: `Attaching to Sentry project ${orgSlug}/${project.slug}. Use --use to pick a different one.`,
    });
    return { id: `${orgSlug}/${project.slug}`, displayName: project.name };
  },

  async materialize(ctx, resource, auth): Promise<Materialized> {
    const ref = parseResourceId(resource.id);
    if (!ref)
      throw new StackError(
        "SENTRY_BAD_RESOURCE_ID",
        "Sentry resource id must be `org-slug/project-slug`.",
      );
    const { orgSlug, projectSlug } = ref;
    const dsn = await fetchDsn(auth.token, orgSlug, projectSlug);
    const secrets: Record<string, string> = { SENTRY_AUTH_TOKEN: auth.token };
    if (dsn) secrets.SENTRY_DSN = dsn;
    secrets.SENTRY_ORG = orgSlug;
    secrets.SENTRY_PROJECT = projectSlug;
    return {
      secrets,
      mcp: {
        name: "sentry",
        type: "stdio",
        command: "npx",
        args: ["-y", "@sentry/mcp-server"],
        env: {
          SENTRY_AUTH_TOKEN: `$(phantom reveal ${TOKEN_SECRET})`,
          SENTRY_HOST: "https://sentry.io",
        },
      },
      urls: { dashboard: `https://sentry.io/organizations/${orgSlug}/projects/${projectSlug}/` },
    };
  },

  async healthcheck(ctx, entry: ServiceEntry): Promise<HealthStatus> {
    const token = await tryRevealSecret(TOKEN_SECRET, ctx);
    if (!token) return { kind: "error", detail: `${TOKEN_SECRET} missing from vault` };
    if (!entry.resource_id) return { kind: "warn", detail: "no resource_id" };
    const ref = parseResourceId(entry.resource_id);
    if (!ref) return { kind: "error", detail: "resource_id is not `org-slug/project-slug`" };
    const { orgSlug, projectSlug } = ref;
    const start = Date.now();
    // Idempotent GET — retry transient 429/5xx so a Sentry hiccup doesn't
    // falsely mark the healthcheck red.
    const res = await fetchWithRetry(`${API}/projects/${orgSlug}/${projectSlug}/`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const latencyMs = Date.now() - start;
    return res.ok ? { kind: "ok", latencyMs } : { kind: "error", detail: `HTTP ${res.status}` };
  },

  dashboardUrl(entry: ServiceEntry): string {
    const ref = entry.resource_id ? parseResourceId(entry.resource_id) : undefined;
    if (!ref) return "https://sentry.io";
    return `https://sentry.io/organizations/${ref.orgSlug}/projects/${ref.projectSlug}/`;
  },
};

export default sentry;

// Sentry slugs are lowercase letters, digits, `-` and `_`. Anything else (an
// extra `/`, `..`, `?`) would be spliced into API paths that carry the token.
const SLUG = /^[A-Za-z0-9_-]+$/;

function parseResourceId(id: string): { orgSlug: string; projectSlug: string } | undefined {
  const parts = id.split("/");
  if (parts.length !== 2) return undefined;
  const [orgSlug, projectSlug] = parts;
  if (!SLUG.test(orgSlug) || !SLUG.test(projectSlug)) return undefined;
  return { orgSlug, projectSlug };
}

async function fetchIdentity(token: string): Promise<Record<string, string> | undefined> {
  try {
    // Idempotent GET — retry so a flaky Sentry gateway doesn't force re-paste.
    const res = await fetchWithRetry(`${API}/users/me/`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return undefined;
    const body = (await res.json()) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(body)) if (typeof v === "string") out[k] = v;
    return out;
  } catch {
    // Network errors surface in healthchecks; don't let them throw uncaught.
    return undefined;
  }
}

async function fetchOrgs(token: string): Promise<Array<{ slug: string; name: string }>> {
  // Idempotent GET — retry transient 429/5xx.
  const res = await fetchWithRetry(`${API}/organizations/`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw listError("organizations", res.status);
  return (await res.json()) as Array<{ slug: string; name: string }>;
}

async function fetchProjects(
  token: string,
  orgSlug: string,
): Promise<Array<{ slug: string; name: string }>> {
  // Idempotent GET.
  const res = await fetchWithRetry(`${API}/organizations/${orgSlug}/projects/`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw listError(`projects in ${orgSlug}`, res.status);
  return (await res.json()) as Array<{ slug: string; name: string }>;
}

// A 401/403/5xx is not "you have none": say what Sentry actually returned.
function listError(what: string, status: number): StackError {
  return new StackError("SENTRY_API_ERROR", `Sentry refused to list ${what} (HTTP ${status}).`);
}

async function fetchDsn(
  token: string,
  orgSlug: string,
  projectSlug: string,
): Promise<string | undefined> {
  // Idempotent GET — called by materialize to fetch the DSN.
  const res = await fetchWithRetry(`${API}/projects/${orgSlug}/${projectSlug}/keys/`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return undefined;
  const keys = (await res.json()) as Array<{ dsn?: { public?: string } }>;
  return keys[0]?.dsn?.public;
}
