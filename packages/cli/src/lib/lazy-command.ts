import type { CommandDef, Resolvable } from "citty";

// A command anywhere in the tree. citty's own SubCommandsDef types children
// as CommandDef<any>; a specific CommandDef<T> is not assignable to
// CommandDef<ArgsDef> under citty 0.2's stricter generics.
//
// `default` and `plugins` are declared here as well as by citty 0.2. citty
// 0.1.x has neither, and a stale workspace install that still links 0.1.6
// into packages/cli made `bun run typecheck` fail on this file alone. The
// intersection is a no-op against the locked 0.2.2 types.
// biome-ignore lint/suspicious/noExplicitAny: mirrors citty's SubCommandsDef
export type AnyCommand = CommandDef<any> & {
  default?: Resolvable<string>;
  plugins?: unknown[];
};

/**
 * A CommandDef whose identity (`meta`) is static but whose every other field
 * is a getter that returns the real command's field once its module has been
 * imported by `load()`.
 *
 * citty resolves every entry in the root `subCommands` table to read
 * `meta.description`/`meta.alias` in two places: rendering `stack --help`,
 * and the `_findSubCommand` alias scan after any token that is not a table
 * key (an unknown command, or no token at all on the `--help` path). With
 * `() => import(...)` entries those reads pulled all ~45 command modules —
 * over 100 ms under Bun — into calls that run no command. The stub resolves
 * to itself instead, so those paths load nothing; dispatch to a real command
 * still imports exactly one module, because citty reads `args`, `subCommands`
 * and `run` only from the entry it resolves to.
 *
 * The delegation must survive how citty actually reads each field:
 *
 * - `args`, `subCommands` and `default` go through `resolveValue`, so
 *   pre-load the getter returns a promise of the real field; post-load it
 *   returns the field verbatim — including `undefined` when absent. citty
 *   guards these reads with `cmd.args || {}` and `subCommands && ...` /
 *   truthiness checks, so a *truthy placeholder that resolves to `undefined`*
 *   (a function or promise field) would defeat the guard: `findSubCommandIndex`
 *   would crash on `Object.entries(undefined)` for arg-less parents like
 *   `telemetry`, and `renderUsage` would iterate `undefined` on leaf
 *   `stack <command> --help` pages. Every citty call site resolves `args` or
 *   `subCommands` — i.e. loads the module — before any truthiness read, so
 *   the post-load branch is always what those reads see.
 *
 * - `run`, `setup`, `cleanup` and `plugins` are read or invoked directly
 *   (`typeof cmd.run === "function"`, `if (cmd.run)`), never through
 *   `resolveValue` — a delegate function here would look truthy even when
 *   the real command has none, changing "No command specified." and
 *   run/default-conflict semantics. They are only read after the args or
 *   subCommands resolve that loads the module, so the getter hands back the
 *   real member: citty's own `E_NO_COMMAND`/`E_DEFAULT_CONFLICT` checks and
 *   the parent-`run`-after-subcommand contract then apply unchanged.
 */
export function lazyCommand(
  meta: { name: string; description: string },
  load: () => Promise<AnyCommand>,
): AnyCommand {
  let cached: Promise<AnyCommand> | undefined;
  let resolvedCmd: AnyCommand | undefined;
  const resolve = () => {
    cached ??= load().then((cmd) => {
      resolvedCmd = cmd;
      return cmd;
    });
    return cached;
  };
  const stub: AnyCommand = {
    meta,
    get args() {
      // `cmd.args || {}`: pre-load the promise resolves to `{}` so arg-less
      // commands parse identically to citty's own fallback.
      return resolvedCmd
        ? resolvedCmd.args
        : (resolve().then((cmd) => cmd.args ?? {}) as AnyCommand["args"]);
    },
    get subCommands() {
      return resolvedCmd
        ? resolvedCmd.subCommands
        : (resolve().then((cmd) => cmd.subCommands) as AnyCommand["subCommands"]);
    },
    get default() {
      return resolvedCmd
        ? resolvedCmd.default
        : (resolve().then((cmd) => cmd.default) as AnyCommand["default"]);
    },
    get run() {
      return resolvedCmd?.run;
    },
    get setup() {
      return resolvedCmd?.setup;
    },
    get cleanup() {
      return resolvedCmd?.cleanup;
    },
    get plugins() {
      return resolvedCmd?.plugins;
    },
  };
  Object.defineProperty(stub, PREFETCH, { value: resolve });
  return stub;
}

/**
 * Symbol slot carrying the stub's loader so the entry can warm the module
 * fetch for the command argv already names (`stack providers …` →
 * providers.ts) while citty and run-cli are still loading. Symbol-keyed:
 * nothing enumerable leaks into citty's subCommands reads or the source
 * tests that pattern-match the registry.
 */
const PREFETCH = Symbol("stack.lazyPrefetch");

/**
 * Start a stub's module fetch without awaiting it. The promise is the same
 * cached one the getters use, so the later dispatch resolves it normally;
 * the swallowed rejection only covers this early reference — the real read
 * still surfaces it. No-op on a plain (non-stub) CommandDef.
 */
export function prefetchLazyCommand(cmd: AnyCommand | undefined): void {
  const prefetch = (cmd as Record<symbol, unknown> | undefined)?.[PREFETCH];
  void (prefetch as (() => Promise<AnyCommand>) | undefined)?.().catch(() => {});
}
