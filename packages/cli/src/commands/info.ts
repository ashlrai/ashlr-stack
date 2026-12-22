import { UNPROVISIONED_CREATED_AT, getService, readConfig } from "@ashlr/stack-core/config";
import { explainUnexpected } from "@ashlr/stack-core/errors";
import { formatJson } from "@ashlr/stack-core/json-file";
import { listSecrets } from "@ashlr/stack-core/phantom";
import { getProvider } from "@ashlr/stack-core/providers";
import type { ProviderContext } from "@ashlr/stack-core/providers/_base";
import { buildInfoJson } from "@ashlr/stack-core/reports";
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
      const { payload, exitCode } = await buildInfoJson(String(args.service));
      process.stdout.write(exitCode === 0 ? formatJson(payload) : `${JSON.stringify(payload)}\n`);
      if (exitCode !== 0) process.exitCode = EXIT_CODES.ERROR;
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
    // The epoch stamp means "never provisioned here", not a real creation date.
    if (entry.created_at !== UNPROVISIONED_CREATED_AT) {
      console.log(
        `    ${colors.dim("created:")}  ${entry.created_at}${entry.created_by ? colors.dim(` by ${entry.created_by}`) : ""}`,
      );
    }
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

/** Vault secret names, or null when Phantom is missing or the vault cannot be read. */
async function readVaultNames(): Promise<Set<string> | null> {
  try {
    return new Set(await listSecrets());
  } catch {
    return null;
  }
}
