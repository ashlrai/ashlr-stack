/**
 * Stack's own options: everything before a bare `--`, and in the short exec
 * form (`stack exec <cmd> ...`) everything up to and including `exec`, since
 * the rest belongs to the wrapped command. Dependency-free so the entry's
 * handshake fast path can use it before the dispatcher loads.
 */
export function stackOptionArgs(argv: string[]): string[] {
  const end = argv.indexOf("--");
  const own = end < 0 ? argv : argv.slice(0, end);
  const command = own.findIndex((arg) => !arg.startsWith("-"));
  const child = own[command + 1];
  return own[command] === "exec" && child && !child.startsWith("-")
    ? own.slice(0, command + 1)
    : own;
}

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
