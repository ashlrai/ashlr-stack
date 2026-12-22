import { PhantomNotInstalledError, jsonError } from "@ashlr/stack-core/errors";
import { isPhantomInstalled, removeSecret } from "@ashlr/stack-core/phantom";
import { EXIT_CODES } from "../exit-codes.ts";
import { colors } from "../ui.ts";

/**
 * Pre-flight guard for commands that shell out to Phantom.
 *
 * Usage:
 *   await requirePhantom();
 *
 * Returns when Phantom is installed. Otherwise prints the install fix (one
 * JSON `{ error }` object under `json`) and exits 1, so the command body
 * never runs against a missing vault. `installed` is a check already under
 * way (`readVault().installed`), so the command spawns no `phantom --version`.
 */
export async function requirePhantom(
  opts: { json?: boolean; installed?: Promise<boolean> } = {},
): Promise<void> {
  if (await (opts.installed ?? isPhantomInstalled())) return;

  // One sentence for every surface (`--json`, MCP, apply summaries, here):
  // what is missing, why Stack needs it, the exact install command.
  const error = new PhantomNotInstalledError();
  if (opts.json) {
    // `--json` callers promise one JSON object on stdout.
    process.stdout.write(`${JSON.stringify(jsonError(error))}\n`);
    process.exit(EXIT_CODES.ERROR);
  }
  console.log();
  console.log(`  ${colors.red("✗")} ${error.message}`);
  console.log();
  process.exit(EXIT_CODES.ERROR);
}

/**
 * Remove vault secrets on behalf of a human-run command and report what
 * Phantom kept. Phantom Secrets (>= 0.7.3) asks for a typed confirmation per
 * secret in an attached terminal and removes nothing headlessly, so Stack
 * hands it the terminal when there is one and otherwise lists the leftovers
 * instead of claiming they were deleted. `quiet` skips that list for callers
 * that report the kept names themselves (`stack remove --json`).
 */
export async function removeVaultSecrets(
  secrets: string[],
  opts: { interactive?: boolean; quiet?: boolean } = {},
): Promise<string[]> {
  const interactive =
    opts.interactive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  const kept: string[] = [];
  for (const secret of secrets) {
    let removed = false;
    try {
      removed = await removeSecret(secret, undefined, { interactive });
    } catch {
      removed = false;
    }
    if (!removed) kept.push(secret);
  }
  if (kept.length > 0 && !opts.quiet) {
    console.log();
    console.log(
      `  ${colors.yellow("!")} Phantom kept ${kept.length} secret(s). Remove them in your terminal if you no longer need them:`,
    );
    for (const secret of kept) console.log(`      ${colors.bold(`phantom remove ${secret}`)}`);
  }
  return kept;
}
