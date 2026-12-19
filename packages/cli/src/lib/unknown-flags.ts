import { closestName } from "@ashlr/stack-core/errors";
import type { ArgsDef, CommandDef } from "citty";
import { normalizeKebabFlags } from "./normalize-args.ts";

/**
 * Find the first option on the command line that the resolved command does
 * not declare.
 *
 * citty parses unknown options into `args` and never complains, so a
 * typo was silently dropped and the command ran without it: `stack list --jsn`
 * printed the human list with exit 0, and `stack upgrade --json` printed a
 * banner an agent could not parse. runCli refuses the command instead.
 *
 * The walk mirrors citty's own subcommand resolution: the first token that
 * does not start with "-" names the subcommand, and the options before it
 * belong to the parent. citty never passes those to the subcommand, so an
 * option before a subcommand name is refused even when the parent declares it
 * (`stack --json list` printed the human list). Left alone:
 *   - everything after a bare `--` (passthrough for `stack exec -- cmd`),
 *   - commands that declare a `_` positional (they forward their argv),
 *   - negative numbers such as `-1`, which are values, not options,
 *   - `--no-<flag>` negation of a declared flag, and `--help`/`-h`.
 */
interface UnknownFlag {
  /** The option as typed, without any `=value`. */
  flag: string;
  /** The command it was given to, e.g. `stack templates list`. */
  command: string;
  /** A declared option within two edits of the typo, kebab-cased. */
  suggestion?: string;
  /**
   * Set when the option was typed before a subcommand name that declares
   * it, e.g. the `list` of `stack --json list`. citty hands the subcommand
   * only the tokens after its name, so the option was dropped even when the
   * parent declares it. A misplaced option the subcommand does not declare
   * either (`stack -v list`) is reported as unknown for the subcommand.
   */
  before?: string;
  /**
   * Set when `flag` is not an option but a positional value the command has
   * no slot for: citty dropped it, so `stack recommend build a saas` searched
   * for "build" alone and `stack add supabase neon` added only supabase. Lists
   * the positionals the command does take, in order.
   */
  extra?: string[];
  /** For `extra`: the command's string options, to point a stray value at one (`--path`). */
  valueOptions?: string[];
  /** A declared option was supplied without its value. */
  missingValue?: boolean;
  /** The command's long options (kebab-cased, no `--help`), listed when nothing is close to the typo. */
  options?: string[];
}

type Resolvable<T> = T | Promise<T> | (() => T) | (() => Promise<T>);

async function resolveValue<T>(value: Resolvable<T> | undefined): Promise<T | undefined> {
  return typeof value === "function" ? await (value as () => T | Promise<T>)() : await value;
}

function ownSubCommand(commands: Record<string, Resolvable<CommandDef>>, name: string) {
  return resolveValue(Object.hasOwn(commands, name) ? commands[name] : undefined);
}

const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const camel = (name: string) => name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const isOption = (token: string) => token.startsWith("-") && token !== "-" && !/^-\d/.test(token);

function check(tokens: string[], args: ArgsDef, command: string, leaf = false): UnknownFlag | null {
  const long = new Set<string>(["help"]);
  const short = new Set<string>(["h"]);
  // Options that take a value: a separate value token is not a positional.
  const valued = new Set<string>();
  const optionalValue = new Set<string>();
  const positionals: string[] = [];
  for (const [key, def] of Object.entries(args)) {
    if (def.type === "positional") {
      positionals.push(key);
      continue;
    }
    long.add(key);
    const aliases = "alias" in def && def.alias ? [def.alias].flat() : [];
    for (const alias of aliases) (alias.length === 1 ? short : long).add(alias);
    if (def.type !== "boolean") for (const name of [key, ...aliases]) valued.add(name);
    // Some commands parse a bare string option themselves to offer a preview
    // or a more specific refusal. Keep consuming explicit values as usual,
    // including on boolean args whose following value goes to rawArgs (e.g.
    // `stack doctor --install locus,lexicon`).
    if ("valueOptional" in def && def.valueOptional === true) {
      for (const name of [key, ...aliases]) {
        valued.add(name);
        optionalValue.add(name);
      }
    }
  }
  let seen = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--") break;
    if (!token.startsWith("-") || token === "-" || /^-\d/.test(token)) {
      seen++;
      if (leaf && seen > positionals.length)
        return {
          flag: token,
          command,
          extra: positionals,
          valueOptions: [...valued].filter((n) => n.length > 1),
        };
      continue;
    }
    if (token.startsWith("--")) {
      const name = camel(token.slice(2).split("=")[0]);
      const negated = name.startsWith("no") ? name.charAt(2).toLowerCase() + name.slice(3) : "";
      if (valued.has(name) && !token.includes("=")) {
        const next = tokens[i + 1];
        if (next === undefined || isOption(next)) {
          if (!optionalValue.has(name)) return { flag: token, command, missingValue: true };
        } else {
          i++;
        }
      }
      if (long.has(name) || (negated && long.has(negated))) continue;
      const flag = token.split("=")[0];
      const best = closestName(
        name,
        [...long].filter((n) => n !== "help"),
      );
      const suggestion = best ? `--${kebab(best)}` : undefined;
      const options = [...long].filter((n) => n !== "help").map((n) => `--${kebab(n)}`);
      return { flag, command, suggestion, options };
    }
    const letters = token.slice(1).split("=")[0];
    for (const c of letters) {
      if (!short.has(c)) return { flag: `-${c}`, command };
    }
    // `-e prod`: a valued short option as the last letter takes the next token.
    const last = letters.at(-1);
    if (last && valued.has(last) && !token.includes("=")) {
      const next = tokens[i + 1];
      if (next === undefined || isOption(next)) {
        if (!optionalValue.has(last)) return { flag: `-${last}`, command, missingValue: true };
      } else {
        i++;
      }
    }
  }
  return null;
}

export async function findUnknownFlag<T extends ArgsDef = ArgsDef>(
  cmd: CommandDef<T>,
  rawArgs: string[],
  command = "stack",
): Promise<UnknownFlag | null> {
  const args = ((await resolveValue(cmd.args as Resolvable<ArgsDef>)) ?? {}) as ArgsDef;
  if ("_" in args) return null;
  const end = rawArgs.indexOf("--");
  const own = end >= 0 ? rawArgs.slice(0, end) : rawArgs;
  const subCommands = await resolveValue(
    cmd.subCommands as Resolvable<Record<string, Resolvable<CommandDef>>> | undefined,
  );
  if (subCommands && Object.keys(subCommands).length > 0) {
    const index = own.findIndex((a) => !a.startsWith("-"));
    if (index >= 0) {
      const name = own[index];
      const sub = await ownSubCommand(subCommands, name);
      // An unknown subcommand is citty's error to report, with usage.
      if (!sub) return null;
      const before = own.slice(0, index);
      const unknown = check(before, args, command);
      if (unknown) return unknown;
      // A declared option before the subcommand is not passed to it either:
      // citty drops it, so `stack --json list` printed the human list.
      const misplaced = before.find((t) => t.startsWith("-") && t !== "-" && !/^-\d/.test(t));
      if (misplaced) {
        const path = `${command} ${name}`;
        const subArgs = ((await resolveValue(sub.args as Resolvable<ArgsDef>)) ?? {}) as ArgsDef;
        // Point at `<sub> --json` only when the subcommand takes that option.
        const subTakesIt = "_" in subArgs || check([misplaced], subArgs, path) === null;
        return {
          flag: misplaced.split("=")[0],
          command: path,
          before: subTakesIt ? name : undefined,
        };
      }
      return await findUnknownFlag(sub, rawArgs.slice(index + 1), `${command} ${name}`);
    }
  }
  return check(own, args, command, true);
}

/**
 * The deepest command a raw argv resolves to, walking citty's rule at each
 * level: the first token that does not start with "-" names the subcommand
 * (and a bare "--" ends the search). Mirrors citty's `_findSubCommand` —
 * an exact key first, then each subcommand's `meta.alias` — so a name that
 * resolves to nothing comes back as `missing` with the chain it was found
 * under. Used both to report an unknown command without letting citty
 * resolve every lazy subcommand, and to pick the command whose usage a
 * parse error should print.
 */
// A command anywhere in the tree — citty's own SubCommandsDef types children
// as CommandDef<any>; a specific CommandDef<T> is not assignable to
// CommandDef<ArgsDef> under citty 0.2's stricter generics.
// biome-ignore lint/suspicious/noExplicitAny: mirrors citty's SubCommandsDef
type AnyCommand = CommandDef<any>;

export async function resolveSubCommandChain(
  cmd: AnyCommand,
  rawArgs: string[],
  parent?: AnyCommand,
): Promise<{ target: AnyCommand; parent?: AnyCommand; missing?: string }> {
  const subCommands = await resolveValue(
    cmd.subCommands as Resolvable<Record<string, Resolvable<CommandDef>>> | undefined,
  );
  if (!subCommands || Object.keys(subCommands).length === 0) {
    return { target: cmd, parent };
  }
  const end = rawArgs.indexOf("--");
  const own = end < 0 ? rawArgs : rawArgs.slice(0, end);
  const index = own.findIndex((arg) => !arg.startsWith("-"));
  if (index < 0) return { target: cmd, parent };
  const name = own[index] as string;
  let sub = await ownSubCommand(subCommands, name);
  if (!sub) {
    // citty also matches each subcommand's meta.alias.
    for (const candidate of Object.values(subCommands)) {
      const resolved = await resolveValue(candidate);
      const meta = (await resolveValue(
        resolved?.meta as Resolvable<{ alias?: string | string[] }> | undefined,
      )) as { alias?: string | string[] } | undefined;
      if (meta?.alias && [meta.alias].flat().includes(name)) {
        sub = resolved;
        break;
      }
    }
  }
  if (!sub) return { target: cmd, parent, missing: name };
  return resolveSubCommandChain(sub, rawArgs.slice(index + 1), cmd);
}

/**
 * The command a raw argv resolves to, as typed (`stack env show`), following
 * the same "first token without a leading -" rule as citty.
 */
export async function commandPath<T extends ArgsDef = ArgsDef>(
  cmd: CommandDef<T>,
  rawArgs: string[],
  command = "stack",
): Promise<string> {
  const subCommands = await resolveValue(
    cmd.subCommands as Resolvable<Record<string, Resolvable<CommandDef>>> | undefined,
  );
  if (!subCommands) return command;
  const index = rawArgs.findIndex((a) => !a.startsWith("-"));
  if (index < 0) return command;
  const name = rawArgs[index];
  const sub = await ownSubCommand(subCommands, name);
  if (!sub) return command;
  return commandPath(sub, rawArgs.slice(index + 1), `${command} ${name}`);
}

/**
 * Verbs people try from other CLIs, mapped to what Stack calls them. Only
 * consulted for top-level commands, after the typo check finds no near match.
 */
const COMMAND_ALIASES: Record<string, string> = {
  install: "stack add <provider>",
  provision: "stack add <provider>",
  uninstall: "stack remove <provider>",
  delete: "stack remove <provider>",
  rm: "stack remove <provider>",
  logout: "stack remove <provider>",
  rotate: "stack login <provider>",
  ls: "stack list",
  new: "stack init",
  secrets: "stack env",
  keys: "stack env",
  check: "stack doctor",
  update: "stack upgrade",
  help: "stack --help",
  create: "stack init",
  connect: "stack add <provider>",
  whoami: "stack status",
  verify: "stack doctor",
  config: "stack status",
};

/**
 * What to say after "Unknown command `x`": the nearest real command when the
 * name is a typo, the Stack equivalent of a verb from another CLI, else where
 * to list them. `path` is the command typed so far (`stack`, `stack env`).
 */
export async function unknownCommandHint(
  parent: AnyCommand,
  name: string,
  path: string,
): Promise<string> {
  const subCommands = await resolveValue(
    parent.subCommands as Resolvable<Record<string, Resolvable<CommandDef>>> | undefined,
  );
  const near = closestName(name, Object.keys(subCommands ?? {}));
  if (near) return `Did you mean \`${path} ${near}\`? Run \`${path} --help\` to list commands.`;
  const alias = path === "stack" ? COMMAND_ALIASES[name] : undefined;
  if (alias) return `Did you mean \`${alias}\`? Run \`${path} --help\` to list commands.`;
  // A group (`stack env`, `stack templates`): name its subcommands here, so the
  // fix is on the line instead of one more `--help` away.
  const names = Object.keys(subCommands ?? {});
  return path !== "stack" && names.length > 0
    ? `Use one of: ${names.join(", ")}. Run \`${path} --help\` for details.`
    : `Run \`${path} --help\` to list commands.`;
}

/**
 * citty's "Missing required positional argument: URL" with the command's
 * usage line appended, so the one-line error shows the exact command to run
 * (the full usage block above it is easy to miss, and is dropped under --json).
 * Required options are part of that line: `stack sync --platform <platform>`.
 */
export async function describeUsageError(
  message: string,
  target: AnyCommand,
  path: string,
): Promise<string> {
  const args = ((await resolveValue(target.args as Resolvable<ArgsDef>)) ?? {}) as ArgsDef;
  const defs = Object.entries(args);
  const slots = [
    ...defs
      .filter(([, def]) => def.type === "string" && def.required === true)
      .map(([key]) => `--${kebab(key)} <${kebab(key)}>`),
    ...defs
      .filter(([, def]) => def.type === "positional")
      .map(([key, def]) => {
        const name = key.toUpperCase();
        return (def as { required?: boolean }).required === false ? `[${name}]` : `<${name}>`;
      }),
  ];
  const usage = slots.length > 0 ? ` Usage: \`${path} ${slots.join(" ")}\`.` : "";
  return `${message}.${usage} Run \`${path} --help\` for details.`;
}

/** Find an unknown command on the way to a help target, without running it. */
export async function unknownHelpCommand<T extends ArgsDef = ArgsDef>(
  cmd: CommandDef<T>,
  rawArgs: string[],
  command = "stack",
): Promise<{ name: string; command: string } | null> {
  const subCommands = await resolveValue(
    cmd.subCommands as Resolvable<Record<string, Resolvable<CommandDef>>> | undefined,
  );
  if (!subCommands || Object.keys(subCommands).length === 0) return null;
  const end = rawArgs.indexOf("--");
  const own = end < 0 ? rawArgs : rawArgs.slice(0, end);
  const index = own.findIndex((arg) => !arg.startsWith("-"));
  if (index < 0) return null;
  const name = own[index];
  const sub = await ownSubCommand(subCommands, name);
  if (!sub) return { name, command };
  return unknownHelpCommand(sub, own.slice(index + 1), `${command} ${name}`);
}

/**
 * `stack scan ./app` fails because the directory is `--path ./app`: when the
 * command takes no positional but has a string option named for one, say so.
 * Otherwise the usual two causes of a stray positional.
 */
function valueHint(unknown: UnknownFlag): string {
  const named = (unknown.extra?.length === 0 ? unknown.valueOptions : undefined)?.find((n) =>
    ["path", "from", "dir", "file", "platform"].includes(n),
  );
  return named
    ? ` Pass it as \`${unknown.command} --${kebab(named)} ${unknown.flag}\`.`
    : " Quote a value that contains spaces, or run the command once per value.";
}

/** One line naming the option, the closest declared one, and where to look. */
export function describeUnknownFlag(unknown: UnknownFlag): string {
  if (unknown.missingValue) {
    return `Option ${unknown.flag} for \`${unknown.command}\` requires a value, for example \`${unknown.command} ${unknown.flag} <value>\`. Run \`${unknown.command} --help\` for usage.`;
  }
  if (unknown.extra) {
    const takes =
      unknown.extra.length === 0
        ? "takes no arguments"
        : `takes ${unknown.extra.map((name) => `<${kebab(name)}>`).join(" ")}`;
    return `Unexpected argument "${unknown.flag}" for \`${unknown.command}\`, which ${takes}.${valueHint(unknown)} Run \`${unknown.command} --help\` for usage.`;
  }
  if (unknown.before) {
    return `Option ${unknown.flag} goes after the subcommand: run \`${unknown.command} ${unknown.flag}\` (see \`${unknown.command} --help\`).`;
  }
  let hint = "";
  if (unknown.suggestion) hint = ` Did you mean ${unknown.suggestion}?`;
  else if (unknown.options)
    hint = unknown.options.length
      ? ` It accepts ${[...unknown.options].sort().join(", ")}.`
      : " It takes no options.";
  return `Unknown option ${unknown.flag} for \`${unknown.command}\`.${hint} Run \`${unknown.command} --help\` for its options.`;
}

/**
 * Join `--opt value` into `--opt=value` for the string options a command with
 * subcommands declares itself (bare `stack env --env prod`).
 *
 * citty names the subcommand by the first token that does not start with
 * "-", so the separate value `prod` was taken for a subcommand and the run
 * failed with "Unknown command prod", although `stack env --help` lists
 * `--env`. Leaf commands and everything after the subcommand name are left
 * to citty, which parses their values itself.
 */
export async function bindParentOptionValues<T extends ArgsDef = ArgsDef>(
  cmd: CommandDef<T>,
  rawArgs: string[],
): Promise<string[]> {
  const subCommands = await resolveValue(
    cmd.subCommands as Resolvable<Record<string, Resolvable<CommandDef>>> | undefined,
  );
  const args = ((await resolveValue(cmd.args as Resolvable<ArgsDef>)) ?? {}) as ArgsDef;
  if (!subCommands || Object.keys(subCommands).length === 0) {
    return "_" in args ? rawArgs : normalizeKebabFlags(rawArgs, args);
  }
  const strings = new Set<string>();
  for (const [key, def] of Object.entries(args)) {
    if (def.type !== "string") continue;
    strings.add(key);
    const aliases = "alias" in def && def.alias ? [def.alias].flat() : [];
    for (const alias of aliases) strings.add(alias);
  }
  const out: string[] = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const token = rawArgs[i];
    if (token === "--") return [...normalizeKebabFlags(out, args), ...rawArgs.slice(i)];
    if (!token.startsWith("-")) {
      const sub = await ownSubCommand(subCommands, token);
      const rest = rawArgs.slice(i + 1);
      return [
        ...normalizeKebabFlags(out, args),
        token,
        ...(sub ? await bindParentOptionValues(sub, rest) : rest),
      ];
    }
    const name = token.startsWith("--") ? camel(token.slice(2)) : token.slice(1);
    const next = rawArgs[i + 1];
    if (!token.includes("=") && strings.has(name) && next !== undefined && !isOption(next)) {
      out.push(`${token}=${next}`);
      i++;
      continue;
    }
    out.push(token);
  }
  return normalizeKebabFlags(out, args);
}
