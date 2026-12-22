import { findProviderRef } from "@ashlr/stack-core/catalog";
import {
  hasConfig,
  readConfig,
  serviceNameForProvider,
  writeConfig,
} from "@ashlr/stack-core/config";
import { closestName } from "@ashlr/stack-core/errors";
import { explainUnexpected } from "@ashlr/stack-core/errors";
import { removeMcpEntry } from "@ashlr/stack-core/mcp-writer";
import { addSecret, revealSecret } from "@ashlr/stack-core/phantom";
import { addService } from "@ashlr/stack-core/pipeline";
import { listProviderNames } from "@ashlr/stack-core/providers";
import { findSwap, suggestSwaps } from "@ashlr/stack-core/swap";
import { defineCommand } from "citty";
import { noConfigMessage, providerOfService } from "../lib/not-in-stack.ts";
import { removeVaultSecrets, requirePhantom } from "../lib/phantom-preflight.ts";
import { colors, intro, outro, outroError, prompts, spinnerBridge } from "../ui.ts";

export const swapCommand = defineCommand({
  meta: {
    name: "swap",
    description: "Migrate a project from one provider to an equivalent in the same category.",
  },
  args: {
    from: {
      type: "positional",
      required: true,
      description: "Provider to remove (e.g. clerk).",
    },
    to: {
      type: "positional",
      required: true,
      description: "Provider to provision (e.g. auth0).",
    },
    dryRun: {
      type: "boolean",
      default: false,
      description: "Print the plan without executing any steps.",
    },
    noRollback: {
      type: "boolean",
      default: false,
      description:
        "Accepted for compatibility; unused by swap (destination setup cleans up on failure, and source removal is not rolled back).",
    },
    keepFrom: {
      type: "boolean",
      default: false,
      description: "Provision `to` without removing `from` (side-by-side migration).",
    },
  },
  async run({ args }) {
    const from = String(args.from);
    const to = String(args.to);

    intro(`stack swap ${from} → ${to}${args.dryRun ? colors.dim(" (dry-run)") : ""}`);

    // ── 0. No-op guard ────────────────────────────────────────────────────
    if (from === to) {
      outroError(
        `Cannot swap "${from}" with itself. Run \`stack providers\` to see other options in the same category.`,
      );
      return;
    }

    // ── 1. Validate both providers exist in the catalog ───────────────────
    const fromRef = findProviderRef(from);
    const toRef = findProviderRef(to);

    if (!fromRef || !toRef) {
      const name = fromRef ? to : from;
      // A service name (`db` for supabase) is not a provider name: say which one to pass.
      const behind = await providerOfService(name);
      const near = behind ?? closestName(name, listProviderNames());
      // Suggest the whole corrected command, not just the name.
      const fixed = fromRef ? `stack swap ${from} ${near}` : `stack swap ${near} ${to}`;
      const hint = behind
        ? ` "${name}" is a service in this stack that uses provider ${behind}; swap takes provider names, so run \`${fixed}\`.`
        : near
          ? ` Did you mean \`${fixed}\`?`
          : "";
      outroError(`Unknown provider "${name}".${hint} Run \`stack providers\` to see the catalog.`);
      return;
    }

    // ── 2. Same category check ────────────────────────────────────────────
    if (fromRef.category !== toRef.category) {
      outroError(
        `Cannot swap: "${from}" is ${colors.bold(fromRef.category)} but "${to}" is ${colors.bold(toRef.category)}. Both providers must be in the same category; run \`stack providers --category ${fromRef.category}\` for alternatives to ${from}.`,
      );
      return;
    }

    // ── 3. Confirm `from` is actually configured ──────────────────────────
    if (!hasConfig()) {
      outroError(noConfigMessage());
      return;
    }

    const config = await readConfig();
    // The service may be named differently from its provider (`[services.db]`
    // with `provider = "supabase"`); swap takes the provider name either way.
    const fromService = serviceNameForProvider(config, from);
    const fromEntry = fromService ? config.services[fromService] : undefined;
    if (!fromService || !fromEntry) {
      outroError(
        `"${from}" is not in this stack, so there is nothing to swap from. ${
          serviceNameForProvider(config, to)
            ? `${to} is already configured; run \`stack list\` to see the stack.`
            : `Run \`stack add ${to}\` to add ${to} directly, or \`stack list\` to see what is configured.`
        }`,
      );
      return;
    }

    // Validate names and config before the Phantom preflight so a typo reports
    // "Unknown provider" instead of the install hint (same order as `stack add`).
    if (!args.dryRun) await requirePhantom();

    // ── 4. Look up the swap pair ──────────────────────────────────────────
    const pair = findSwap(from, to);
    if (!pair) {
      const suggestions = suggestSwaps(from);
      if (suggestions.length > 0) {
        console.log(
          colors.yellow(
            `  ⚠ No registered swap pair for ${from} → ${to}. Swap will proceed without env-key aliases.`,
          ),
        );
        console.log(colors.dim(`  Known swaps from "${from}": ${suggestions.join(", ")}`));
      } else {
        console.log(
          colors.yellow(
            `  ⚠ No registered swap pairs for "${from}". Proceeding without env-key aliases.`,
          ),
        );
      }
      console.log();
    }

    const aliases = pair?.aliases ?? {};
    const aliasEntries = Object.entries(aliases);

    // ── 5. Show the plan ──────────────────────────────────────────────────
    console.log();
    console.log(`  ${colors.bold("Plan:")}`);
    console.log(
      `    ${colors.cyan("1.")} Provision  ${colors.bold(to)}  (${toRef.category} · ${toRef.authKind})`,
    );
    if (aliasEntries.length > 0) {
      console.log(`    ${colors.cyan("2.")} Mirror aliases:`);
      for (const [newKey, oldKey] of aliasEntries) {
        console.log(`         ${colors.dim(newKey)} → ${colors.bold(oldKey)}`);
      }
    } else {
      console.log(
        `    ${colors.cyan("2.")} Mirror aliases  ${colors.dim("(none registered for this pair)")}`,
      );
    }
    if (args.keepFrom) {
      console.log(
        `    ${colors.cyan("3.")} Keep ${colors.bold(from)}  ${colors.dim("(--keepFrom set)")}`,
      );
    } else {
      console.log(
        `    ${colors.cyan("3.")} Remove  ${colors.bold(from)}${fromService === from ? "" : ` (service ${fromService})`}  (${fromEntry.secrets.length} secret(s))`,
      );
    }
    console.log();

    // ── 6. Dry-run: exit here ─────────────────────────────────────────────
    if (args.dryRun) {
      outro(colors.dim("dry-run complete — nothing written."));
      return;
    }

    // ── 7. Confirm (TTY only) ─────────────────────────────────────────────
    if (process.stdout.isTTY) {
      const confirmed = await prompts.confirm({
        message: `Swap ${colors.bold(from)} → ${colors.bold(to)}?`,
        initialValue: true,
      });
      if (!confirmed || prompts.isCancel(confirmed)) {
        outroError(
          `Cancelled; nothing was changed. Run \`stack swap ${from} ${to}\` to try again.`,
        );
        return;
      }
      console.log();
    }

    // ── 8. Provision `to` ─────────────────────────────────────────────────
    const spinner = prompts.spinner();

    try {
      spinner.start(`Provisioning ${to}…`);
      await addService({
        providerName: to,
        interactive: process.stdout.isTTY === true,
        ...spinnerBridge(spinner, `Provisioning ${to}…`),
      });
      spinner.stop(`${colors.green("●")} ${to} provisioned.`);
    } catch (err) {
      spinner.stop(colors.red("Provisioning failed."));
      outroError(
        `Failed to provision ${to}: ${explainUnexpected(err).replace(/\.$/, "")}. ${from} is unchanged; fix the cause, then run \`stack swap ${from} ${to}\` again.`,
      );
      return;
    }

    // ── 9. Mirror alias secrets ───────────────────────────────────────────
    if (aliasEntries.length > 0) {
      console.log();
      console.log(colors.dim("  Mirroring env-key aliases…"));
      for (const [newKey, oldKey] of aliasEntries) {
        try {
          const value = await revealSecret(newKey);
          if (value) {
            await addSecret(oldKey, value);
            console.log(`  ${colors.green("✓")} ${newKey} → ${oldKey}`);
          } else {
            console.log(colors.yellow(`  ⚠ ${newKey} has no value — alias ${oldKey} not written.`));
          }
        } catch (err) {
          const unreadable =
            (err as { code?: string }).code === "PHANTOM_TRUSTED_TERMINAL_REQUIRED";
          console.log(
            colors.yellow(
              unreadable
                ? `  ⚠ Phantom does not hand stored values to Stack, so alias ${oldKey} was not written. Add it yourself: \`phantom add ${oldKey}\` and paste the ${newKey} value.`
                : `  ⚠ Could not mirror ${newKey} → ${oldKey}: ${explainUnexpected(err)}`,
            ),
          );
        }
      }
    }

    // ── 10. Remove `from` (unless --keepFrom) ─────────────────────────────
    if (!args.keepFrom) {
      console.log();
      console.log(colors.dim(`  Removing ${from}…`));
      try {
        const freshConfig = await readConfig();
        const entry = Object.hasOwn(freshConfig.services, fromService)
          ? freshConfig.services[fromService]
          : undefined;
        if (entry) {
          await removeVaultSecrets(entry.secrets);
          if (entry.mcp) {
            try {
              await removeMcpEntry(entry.mcp);
            } catch {
              /* best-effort */
            }
          }
          delete freshConfig.services[fromService];
          await writeConfig(freshConfig);
        }
        console.log(`  ${colors.green("✓")} ${from} removed.`);
      } catch (err) {
        // `to` is already live — do NOT revert it. Warn and let the user clean up.
        console.log();
        console.log(
          colors.yellow(
            `  ⚠ Failed to remove ${from}: ${explainUnexpected(err)}\n` +
              `  ${to} is live. Run \`stack remove ${from}\` manually to finish the swap.`,
          ),
        );
        // Don't exit non-zero — the swap is 90% done.
      }
    }

    // ── 11. Outro ─────────────────────────────────────────────────────────
    console.log();
    outro(
      `${colors.green("✓")} Swapped ${from} → ${to}. ` +
        `Review .env.example changes with ${colors.bold("stack env export --example --force")}`,
    );
  },
});
