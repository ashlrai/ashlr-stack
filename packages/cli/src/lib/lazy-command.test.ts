import { expect, test } from "bun:test";
import type { ArgsDef, CommandDef } from "citty";
import { type AnyCommand, lazyCommand, prefetchLazyCommand } from "./lazy-command.ts";

const resolveValue = async <T>(value: unknown): Promise<T | undefined> =>
  typeof value === "function" ? await (value as () => Promise<T>)() : await (value as T);

const context = { args: {}, rawArgs: [], cmd: {} };

function countingLoader(cmd: AnyCommand) {
  let loads = 0;
  const stub = lazyCommand({ name: "x", description: "desc" }, async () => {
    loads += 1;
    return cmd;
  });
  return { stub, loads: () => loads };
}

test("meta resolves without loading the command module", async () => {
  const { stub, loads } = countingLoader({ meta: { name: "x", description: "desc" } });
  // This is the read `stack --help` and the alias scan make on every entry.
  const meta = await resolveValue<{ name: string }>(stub.meta);
  expect(meta?.name).toBe("x");
  expect(loads()).toBe(0);
});

test("args, subCommands and default delegate to the loaded command", async () => {
  const args: ArgsDef = { json: { type: "boolean" } };
  const subCommands = { child: { meta: { name: "child" } } };
  const { stub, loads } = countingLoader({ args, subCommands, default: "child" });
  expect(await resolveValue(stub.args)).toBe(args);
  expect(await resolveValue(stub.subCommands)).toBe(subCommands);
  expect(await resolveValue(stub.default)).toBe("child");
  // The loader is shared: the first resolution pays for the module once.
  expect(loads()).toBe(1);
});

test("a leaf's subCommands field reads falsy after args resolve", async () => {
  // citty's renderUsage checks `cmd.subCommands` truthiness before resolving
  // it — on a leaf the resolved value must itself be absent, not a promise
  // of undefined, or the usage render crashes. Once `args` has been awaited
  // (which every citty path does first), the getter returns the real field.
  const { stub } = countingLoader({ args: {} });
  await resolveValue(stub.args);
  expect(stub.subCommands).toBeUndefined();
});

test("a parent's subCommands field reads as the real map after args resolve", async () => {
  const subCommands = { child: { meta: { name: "child" } } };
  const { stub } = countingLoader({ args: {}, subCommands });
  await resolveValue(stub.args);
  expect(stub.subCommands).toBe(subCommands);
});

test("subCommands resolves through the loader before the module is loaded", async () => {
  const subCommands = { child: { meta: { name: "child" } } };
  const { stub, loads } = countingLoader({ subCommands });
  expect(loads()).toBe(0);
  expect(await resolveValue(stub.subCommands)).toBe(subCommands);
  expect(loads()).toBe(1);
});

test("an arg-less command resolves args the way citty's `cmd.args || {}` does", async () => {
  const { stub } = countingLoader({ subCommands: { child: {} } });
  // citty reads `resolveValue(cmd.args || {})` — with no args field the stub
  // must resolve to {} (not a truthy thunk of `undefined`, which crashes
  // _isValueFlag on arg-less parents like `telemetry`).
  expect(await resolveValue(stub.args || {})).toEqual({});
});

test("run delegates to the real command with the caller's context", async () => {
  let seen: unknown;
  const cmd: CommandDef = {
    run: async (ctx) => {
      seen = ctx;
      return "ran";
    },
  };
  const { stub } = countingLoader(cmd);
  // citty only reads `cmd.run` after resolving args/subCommands, i.e. post-load.
  await resolveValue(stub.args);
  const ctx = { ...context };
  expect(await stub.run?.(ctx as never)).toBe("ran");
  expect(seen).toBe(ctx);
});

test("run is absent on a loaded command that has none, so citty's own checks apply", async () => {
  // A delegate `run` would be truthy even when the real command lacks one,
  // suppressing citty's E_NO_COMMAND and E_DEFAULT_CONFLICT branches. The
  // getter hands back the real member — `undefined` — so a parent without
  // run keeps "No command specified." and `default` keeps its conflict check.
  const { stub } = countingLoader({ subCommands: { child: {} } });
  expect(stub.run).toBeUndefined();
  await resolveValue(stub.subCommands);
  expect(stub.run).toBeUndefined();
});

test("default delegates through resolveValue", async () => {
  const { stub } = countingLoader({ subCommands: { child: {} }, default: "child" });
  expect(await resolveValue(stub.default)).toBe("child");
});

test("prefetchLazyCommand starts the module fetch once, through the shared loader", async () => {
  const cmd: AnyCommand = { meta: { name: "x", description: "desc" }, args: {} };
  const { stub, loads } = countingLoader(cmd);
  prefetchLazyCommand(stub);
  // The fetch is in flight before any getter is read.
  expect(loads()).toBe(1);
  expect(await resolveValue(stub.args)).toEqual({});
  // The dispatch read resolves the same cached promise — no second import.
  expect(loads()).toBe(1);
});

test("prefetchLazyCommand is a no-op on a plain command", () => {
  expect(() => prefetchLazyCommand({ meta: { name: "x", description: "d" } })).not.toThrow();
  expect(() => prefetchLazyCommand(undefined)).not.toThrow();
});

test("setup, cleanup and plugins read the real fields after load", async () => {
  const setup = () => {};
  const cleanup = () => {};
  const { stub } = countingLoader({ setup, cleanup, plugins: [] });
  expect(stub.setup).toBeUndefined();
  await resolveValue(stub.args);
  expect(stub.setup).toBe(setup);
  expect(stub.cleanup).toBe(cleanup);
  expect(stub.plugins).toEqual([]);
});
