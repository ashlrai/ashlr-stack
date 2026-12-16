import { type ArgsDef, type CommandDef, runCommand, runMain } from "citty";
import pc from "picocolors";
import { EXIT_CODES } from "../exit-codes.ts";
import { formatDebugStack, isDebugEnv, setDebugMode } from "../ui.ts";
import {
  bindParentOptionValues,
  commandPath,
  describeUnknownFlag,
  findUnknownFlag,
  unknownHelpCommand,
} from "./unknown-flags.ts";

export interface RunCliIo {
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
  const debug = debugFlag || isDebugEnv(io.env.STACK_DEBUG);
  // `stack env --env prod`: keep the value from being read as a subcommand.
  const rawArgs = await bindParentOptionValues(cmd, withoutDebug);
  const wantsHelp = rawArgs.includes("--help") || rawArgs.includes("-h");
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
  setDebugMode(debug);
  try {
    await runCommand(cmd, { rawArgs });
    return typeof process.exitCode === "number" ? process.exitCode : EXIT_CODES.OK;
  } catch (error) {
    // citty raises CLIError (not exported) while resolving the subcommand and
    // parsing its arguments, before any command body runs. runMain re-parses,
    // prints the matching usage and the error, and exits 1.
    if (error instanceof Error && error.name === "CLIError") {
      // With --json the caller parses stdout, so usage text there is noise
      // (`stack info --json` printed the info usage and no JSON at all).
      if (rawArgs.includes("--json")) {
        const path = await commandPath(cmd, rawArgs);
        const message = `${error.message}. Run \`${path} --help\` for usage.`;
        io.stdout?.(JSON.stringify({ error: message }));
        io.stderr(`  ${pc.red("✗")} ${message}`);
        process.exitCode = EXIT_CODES.ERROR;
        return EXIT_CODES.ERROR;
      }
      await runMain(cmd, { rawArgs });
      return EXIT_CODES.ERROR;
    }
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`  ${pc.red("✗")} ${message}`);
    if (debug) {
      const stack = formatDebugStack(error);
      if (stack) io.stderr(stack);
    }
    process.exitCode = EXIT_CODES.ERROR;
    return EXIT_CODES.ERROR;
  } finally {
    setDebugMode(undefined);
  }
}
