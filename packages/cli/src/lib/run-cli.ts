import { explainUnexpected } from "@ashlr/stack-core/errors";
import { type ArgsDef, type CommandDef, runCommand, runMain, showUsage } from "citty";
import pc from "picocolors";
import { EXIT_CODES } from "../exit-codes.ts";
import { stackOptionArgs } from "./option-args.ts";
import {
  bindParentOptionValues,
  commandPath,
  describeUnknownFlag,
  describeUsageError,
  findUnknownFlag,
  resolveSubCommandChain,
  unknownCommandHint,
  unknownHelpCommand,
} from "./unknown-flags.ts";

interface RunCliIo {
  stdout?: (line: string) => void;
  stderr: (line: string) => void;
  env: NodeJS.ProcessEnv;
}

const defaultIo: RunCliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
  env: process.env,
};

/**
 * One-line form for a command-line usage error (bad command, bad args).
 *
 * citty 0.1 delegated this to consola, which rendered env-dependently: a
 * bracketed `[error] msg` under CI/test runners, a padded ` ERROR  msg`
 * elsewhere — and its fancy reporter consumed the backticks citty put around
 * names, so the two environments genuinely printed different text. Keeping
 * both shapes here preserves the logged contract in each environment.
 */
function formatUsageError(message: string, env: NodeJS.ProcessEnv): string {
  const ciReporter =
    Boolean(env.CI && env.CI !== "false") || Boolean(env.TEST) || env.NODE_ENV === "test";
  return ciReporter ? `[error] ${message}` : ` ERROR  ${message.replaceAll("`", "")}`;
}

export { stackOptionArgs };

/**
 * Remove the global `--debug` flag. Arguments after a `--` separator, and
 * everything after `exec` (which forwards its argv to the wrapped command),
 * pass through untouched: `stack exec node app.js --debug` keeps it.
 */
export function takeDebugFlag(argv: string[]): { argv: string[]; debug: boolean } {
  let end = argv.indexOf("--");
  if (end === -1) end = argv.length;
  const firstCommand = argv.findIndex((arg) => !arg.startsWith("-"));
  if (firstCommand !== -1 && firstCommand < end && argv[firstCommand] === "exec")
    end = firstCommand;
  const head = argv.slice(0, end).filter((arg) => arg !== "--debug");
  return { argv: [...head, ...argv.slice(end)], debug: head.length !== end };
}

/**
 * Run the CLI like citty's `runMain`, but report a failed command as one
 * line on stderr instead of a stack trace followed by the same message again.
 * Pass `--debug` (or set STACK_DEBUG=1) to also print the stack. Returns the
 * exit code and sets `process.exitCode`, so callers (telemetry) still run
 * afterwards.
 */
export async function runCli<T extends ArgsDef = ArgsDef>(
  cmd: CommandDef<T>,
  argv: string[],
  io: RunCliIo = defaultIo,
): Promise<number> {
  const { argv: withoutDebug, debug: debugFlag } = takeDebugFlag(argv);
  const debug = debugFlag || Boolean(io.env.STACK_DEBUG);
  // Everything below is inside this try: a failure in the pre-checks, the
  // help path, or a lazy `subCommands` import must still print one line —
  // an escape would surface as an unhandled rejection and a stack trace.
  try {
    // `stack env --env prod`: keep the value from being read as a subcommand.
    const rawArgs = await bindParentOptionValues(cmd, withoutDebug);
    // `stack exec node --help` is the child's flag, not a request for our help.
    const ownArgs = stackOptionArgs(rawArgs);
    const wantsHelp = ownArgs.includes("--help") || ownArgs.includes("-h");
    const wantsVersion = rawArgs.length === 1 && rawArgs[0] === "--version";
    if (wantsHelp) {
      const unknown = await unknownHelpCommand(cmd, rawArgs);
      if (unknown) {
        io.stderr(
          `  ${pc.red("✗")} Unknown command "${unknown.name}". Run \`${unknown.command} --help\` for available commands.`,
        );
        process.exitCode = EXIT_CODES.ERROR;
        return EXIT_CODES.ERROR;
      }
    }
    if (wantsHelp || wantsVersion) {
      await runMain(cmd, { rawArgs });
      return EXIT_CODES.OK;
    }
    // citty ignores options a command does not declare, so a typo (`--jsn`)
    // ran the command without it and exited 0. Refuse before anything runs.
    const unknown = await findUnknownFlag(cmd, rawArgs);
    if (unknown) {
      const message = describeUnknownFlag(unknown);
      if (rawArgs.includes("--json")) io.stdout?.(JSON.stringify({ error: message }));
      io.stderr(`  ${pc.red("✗")} ${message}`);
      process.exitCode = EXIT_CODES.ERROR;
      return EXIT_CODES.ERROR;
    }
    // Detect an unresolvable subcommand here: citty reports it after resolving
    // every lazy subcommand (its meta.alias fallback), and its plain message
    // drops the backticks + `[error]` prefix consola used to render. Emitting
    // the error ourselves keeps the typo path fast and the output stable.
    const chain = await resolveSubCommandChain(cmd, rawArgs);
    if (chain.missing) {
      const path = await commandPath(cmd, rawArgs);
      const message = `Unknown command \`${chain.missing}\`. ${await unknownCommandHint(chain.target, chain.missing, path)}`;
      if (rawArgs.includes("--json")) {
        io.stdout?.(JSON.stringify({ error: message }));
        io.stderr(`  ${pc.red("✗")} ${message}`);
      } else {
        await showUsage(chain.target, chain.parent);
        io.stderr(formatUsageError(message, io.env));
      }
      process.exitCode = EXIT_CODES.ERROR;
      return EXIT_CODES.ERROR;
    }
    await runCommand(cmd, { rawArgs });
    return typeof process.exitCode === "number" ? process.exitCode : EXIT_CODES.OK;
  } catch (error) {
    // citty raises CLIError (not exported) while resolving the subcommand and
    // parsing its arguments, before any command body runs. Re-print the
    // resolved command's usage and the one-line error ourselves (citty's
    // runMain renders them, but citty 0.2 no longer carries consola's
    // `[error]` reporter format). `withoutDebug` stands in for the bound
    // rawArgs here — a throw before the bind leaves no rawArgs to reuse.
    if (error instanceof Error && error.name === "CLIError") {
      try {
        // With --json the caller parses stdout, so usage text there is noise
        // (`stack info --json` printed the info usage and no JSON at all).
        if (withoutDebug.includes("--json")) {
          const path = await commandPath(cmd, withoutDebug);
          const { target } = await resolveSubCommandChain(cmd, withoutDebug);
          const message = await describeUsageError(error.message, target, path);
          io.stdout?.(JSON.stringify({ error: message }));
          io.stderr(`  ${pc.red("✗")} ${message}`);
          process.exitCode = EXIT_CODES.ERROR;
          return EXIT_CODES.ERROR;
        }
        const resolved = await resolveSubCommandChain(cmd, withoutDebug);
        await showUsage(resolved.target, resolved.parent);
        const path = await commandPath(cmd, withoutDebug);
        io.stderr(
          formatUsageError(await describeUsageError(error.message, resolved.target, path), io.env),
        );
        process.exitCode = EXIT_CODES.ERROR;
        return EXIT_CODES.ERROR;
      } catch {
        // Even the usage-reporting path failed — fall through to the
        // one-line error so nothing escapes as an unhandled rejection.
      }
    }
    io.stderr(`  ${pc.red("✗")} ${explainUnexpected(error)}`);
    if (debug && error instanceof Error && error.stack) io.stderr(error.stack);
    process.exitCode = EXIT_CODES.ERROR;
    return EXIT_CODES.ERROR;
  }
}
