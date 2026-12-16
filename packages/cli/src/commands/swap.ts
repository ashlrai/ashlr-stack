import {
  addSecret,
  addService,
  findProviderRef,
  findSwap,
  hasConfig,
  listProviderNames,
  readConfig,
  revealSecret,
  suggestSwaps,
  writeConfig,
} from "@ashlr/stack-core";
import { removeMcpEntry } from "@ashlr/stack-core/mcp-writer";
import { defineCommand } from "citty";
import { removeVaultSecrets, requirePhantom } from "../lib/phantom-preflight.ts";
import { closestName } from "../lib/unknown-flags.ts";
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

    if (!fromRef) {
      const near = closestName(from, listProviderNames());
      const next = near
        ? ` Did you mean ${near}? Run \`stack swap ${near} ${to}\`, or \`stack providers\` to see all supported providers.`
        : " Run `stack providers` to see all supported providers.";
      outroError(`Unknown provider "${from}" (not in the Stack catalog).${next}`);
      return;
    }
    if (!toRef) {
      const near = closestName(to, listProviderNames());
      const next = near
        ? ` Did you mean ${near}? Run \`stack swap ${from} ${near}\`, or \`stack providers\` to see all supported providers.`
        : " Run `stack providers` to see all supported providers.";
      outroError(`Unknown provider "${to}" (not in the Stack catalog).${next}`);
      return;
    }

    // ── 2. Same category check ────────────────────────────────────────────
    if (fromRef.category !== toRef.category) {
      outroError(
        `Cannot swap: "${from}" is ${colors.bold(fromRef.category)} but "${to}" is ${colors.bold(toRef.category)}. Both providers must be in the same category so Stack can migrate equivalent services. Run \`stack providers --category ${fromRef.category.toLowerCase()}\` to see compatible replacements for ${from}.`,
      );
      return;
    }

    // ── 3. Confirm `from` is actually configured ──────────────────────────
    if (!hasConfig()) {
      outroError(
        "No .stack.toml found in the current directory, so there is no stack to swap services in. Run `stack init` first.",
      );
      return;
    }

    const config = await readConfig();
    const fromEntry = config.services[from];
    if (!fromEntry) {
      const configured = Object.keys(config.services).sort();
      const configuredNote =
        configured.length > 0
          ? ` Configured services: ${configured.join(", ")}.`
          : " This stack has no services yet.";
      outroError(
        `"${from}" is not configured in this stack — nothing to swap from.${configuredNote} Run \`stack add ${to}\` to add ${to} directly, or \`stack list\` to inspect active services.`,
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
        `    ${colors.cyan("3.")} Remove  ${colors.bold(from)}  (${fromEntry.secrets.length} secret(s))`,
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
        outroError("Cancelled.");
        return;
      }
      console.log();
    }

    // ── 8. Provision `to` ─────────────────────────────────────────────────
    const spinner = prompts.spinner();
    let toProvisioned = false;

    try {
      spinner.start(`Provisioning ${to}…`);
      await addService({
        providerName: to,
        interactive: process.stdout.isTTY === true,
        ...spinnerBridge(spinner, `Provisioning ${to}…`),
      });
      toProvisioned = true;
      spinner.stop(`${colors.green("●")} ${to} provisioned.`);
    } catch (err) {
      spinner.stop(colors.red("Provisioning failed."));
      outroError(
        `Failed to provision ${to}: ${(err as Error).message.replace(/\.$/, "")}. ${from} is unchanged; fix the cause, then run \`stack swap ${from} ${to}\` again.`,
        err,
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
                : `  ⚠ Could not mirror ${newKey} → ${oldKey}: ${(err as Error).message}`,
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
        const entry = freshConfig.services[from];
        if (entry) {
          await removeVaultSecrets(entry.secrets);
          if (entry.mcp) {
            try {
              await removeMcpEntry(entry.mcp);
            } catch {
              /* best-effort */
            }
          }
          delete freshConfig.services[from];
          await writeConfig(freshConfig);
        }
        console.log(`  ${colors.green("✓")} ${from} removed.`);
      } catch (err) {
        // `to` is already live — do NOT revert it. Warn and let the user clean up.
        console.log();
        console.log(
          colors.yellow(
            `  ⚠ Failed to remove ${from}: ${(err as Error).message}\n` +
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
