import {
  type ServiceEntry,
  UNRECORDED_CREATED_AT,
  getService,
  readConfig,
} from "@ashlr/stack-core/config";
import { explainUnexpected, jsonError } from "@ashlr/stack-core/errors";
import { formatJson } from "@ashlr/stack-core/json-file";
import { isPhantomInstalled, listSecrets } from "@ashlr/stack-core/phantom";
import { getProvider } from "@ashlr/stack-core/providers";
import type { HealthStatus, ProviderContext } from "@ashlr/stack-core/providers/_base";
import { defineCommand } from "citty";
import { EXIT_CODES } from "../exit-codes.ts";
import { notInStackMessage } from "../lib/not-in-stack.ts";
import { colors, intro, logEvent, outro, outroError, prompts } from "../ui.ts";

/**
 * `stack info <service>` — deep-dive on a configured service. Prints its
 * provider, resource id, region, secret slots (with vault presence), MCP
 * wiring, dashboard URL, and runs a fresh healthcheck.
 */
export const infoCommand = defineCommand({
  meta: {
    name: "info",
    description: "Show everything Stack knows about a configured service.",
  },
  args: {
    service: { type: "positional", required: true, description: "Service name." },
    json: {
      type: "boolean",
      default: false,
      description: "Emit machine-readable JSON (schema ashlr.stack.info/v1, secret names only).",
    },
  },
  async run({ args }) {
    if (args.json) {
      await runInfoJson(String(args.service));
      return;
    }
    intro(`stack info ${args.service}`);
    const config = await readConfig();
    const entry = getService(config, String(args.service));
    if (!entry) {
      outroError(notInStackMessage(String(args.service), Object.keys(config.services)));
      return;
    }

    const provider = await getProvider(entry.provider, String(args.service));
    // null = vault unreadable (Phantom missing, no .phantom.toml, timeout):
    // show slot presence as unknown rather than reporting everything missing.
    const vaultKeys = await readVaultNames();

    console.log();
    console.log(`  ${colors.bold(provider.displayName)}  ${colors.dim(provider.category)}`);
    console.log(`    ${colors.dim("resource:")} ${entry.resource_id ?? "(not provisioned)"}`);
    if (entry.region) console.log(`    ${colors.dim("region:")}   ${entry.region}`);
    console.log(`    ${colors.dim("auth:")}     ${provider.authKind}`);
    console.log(
      `    ${colors.dim("created:")}  ${createdAt(entry) ?? "(not recorded in this checkout)"}${entry.created_by ? colors.dim(` by ${entry.created_by}`) : ""}`,
    );
    if (provider.docs) console.log(`    ${colors.dim("docs:")}     ${provider.docs}`);
    const dashboard = provider.dashboardUrl?.(entry);
    if (dashboard) console.log(`    ${colors.dim("dash:")}     ${dashboard}`);
    if (entry.mcp) console.log(`    ${colors.dim("mcp:")}      ${entry.mcp}`);
    if (entry.meta && Object.keys(entry.meta).length > 0) {
      console.log(`    ${colors.dim("meta:")}     ${JSON.stringify(entry.meta)}`);
    }
    console.log();

    console.log(`  ${colors.bold("secrets")}`);
    for (const slot of entry.secrets) {
      if (!vaultKeys) {
        console.log(`    ${colors.yellow("?")} ${slot.padEnd(30)} ${colors.yellow("unknown")}`);
        continue;
      }
      const present = vaultKeys.has(slot);
      const dot = present ? colors.green("●") : colors.red("○");
      const tag = present ? colors.dim("in vault") : colors.red("missing");
      console.log(`    ${dot} ${slot.padEnd(30)} ${tag}`);
    }
    console.log();

    if (provider.healthcheck) {
      const ctx: ProviderContext = {
        cwd: process.cwd(),
        interactive: false,
        log: logEvent,
      };
      const spinner = prompts.spinner();
      spinner.start("Running healthcheck…");
      try {
        const status = await provider.healthcheck(ctx, entry);
        if (status.kind === "ok") {
          spinner.stop(
            `${colors.green("●")} healthy${status.latencyMs ? colors.dim(` (${status.latencyMs}ms)`) : ""}`,
          );
        } else if (status.kind === "warn") {
          spinner.stop(`${colors.yellow("●")} warning: ${status.detail}`);
        } else {
          spinner.stop(`${colors.red("●")} error: ${status.detail}`);
        }
      } catch (err) {
        spinner.stop(`${colors.red("●")} healthcheck threw: ${explainUnexpected(err)}`);
      }
    }
    outro("");
  },
});

/** Vault secret names, or null when the vault cannot be read. */
async function readVaultNames(): Promise<Set<string> | null> {
  if (!(await isPhantomInstalled())) return null;
  try {
    return new Set(await listSecrets());
  } catch {
    return null;
  }
}

/**
 * `stack info <service> --json`: one JSON object on stdout, no banner. A
 * missing project or service prints `{"error": ...}` and exits 1, like
 * `stack doctor --json`. `in_vault` is null when the vault is unreadable.
 */
async function runInfoJson(service: string): Promise<void> {
  const fail = (error: string) => {
    process.stdout.write(`${JSON.stringify(jsonError(error))}\n`);
    process.exitCode = EXIT_CODES.ERROR;
  };
  let entry: ServiceEntry | undefined;
  let configured: string[] = [];
  try {
    const config = await readConfig();
    configured = Object.keys(config.services);
    entry = getService(config, service);
  } catch (err) {
    fail(explainUnexpected(err));
    return;
  }
  if (!entry) {
    fail(notInStackMessage(service, configured));
    return;
  }
  let provider: Awaited<ReturnType<typeof getProvider>>;
  try {
    provider = await getProvider(entry.provider, service);
  } catch (err) {
    // A hand-edited or newer .stack.toml can name a provider this CLI lacks;
    // keep the one-JSON-object contract instead of a human error line.
    fail(explainUnexpected(err));
    return;
  }
  const vaultKeys = await readVaultNames();
  let health: HealthStatus | null = null;
  if (provider.healthcheck) {
    const ctx: ProviderContext = { cwd: process.cwd(), interactive: false, log: () => {} };
    try {
      health = await provider.healthcheck(ctx, entry);
    } catch (err) {
      health = { kind: "error", detail: `healthcheck threw: ${explainUnexpected(err)}` };
    }
  }
  const report = {
    schema: "ashlr.stack.info/v1",
    service,
    provider: entry.provider,
    display_name: provider.displayName,
    category: provider.category,
    auth_kind: provider.authKind,
    resource_id: entry.resource_id ?? null,
    region: entry.region ?? null,
    created_at: createdAt(entry) ?? null,
    created_by: entry.created_by ?? null,
    docs: provider.docs || null,
    dashboard: provider.dashboardUrl?.(entry) || null,
    mcp: entry.mcp ?? null,
    meta: entry.meta ?? {},
    secrets: entry.secrets.map((name) => ({
      name,
      in_vault: vaultKeys ? vaultKeys.has(name) : null,
    })),
    health,
  };
  process.stdout.write(formatJson(report));
}

/** When the service was set up here; nothing for a fresh clone's placeholder. */
function createdAt(entry: ServiceEntry): string | undefined {
  return entry.created_at === UNRECORDED_CREATED_AT ? undefined : entry.created_at;
}
