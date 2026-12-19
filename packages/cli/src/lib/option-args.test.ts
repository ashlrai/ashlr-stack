import { expect, test } from "bun:test";
import { stackOptionArgs, takeDebugFlag } from "./option-args.ts";

test("stackOptionArgs keeps everything before a bare `--`", () => {
  expect(stackOptionArgs(["list", "--json"])).toEqual(["list", "--json"]);
  expect(stackOptionArgs(["exec", "--json", "--", "node", "--help"])).toEqual(["exec", "--json"]);
  expect(stackOptionArgs([])).toEqual([]);
});

test("stackOptionArgs stops at `exec` in the short form, where the rest is the wrapped command", () => {
  expect(stackOptionArgs(["--json", "exec", "node", "--version"])).toEqual(["--json", "exec"]);
  // `exec` followed by a flag or nothing is still Stack's own invocation.
  expect(stackOptionArgs(["exec", "--help"])).toEqual(["exec", "--help"]);
  expect(stackOptionArgs(["exec"])).toEqual(["exec"]);
  // Only the command position counts: `exec` as an argument to another command is not special.
  expect(stackOptionArgs(["add", "exec", "--json"])).toEqual(["add", "exec", "--json"]);
});

test("takeDebugFlag strips Stack's --debug but not the wrapped command's", () => {
  expect(takeDebugFlag(["--debug", "list"])).toEqual({ argv: ["list"], debug: true });
  expect(takeDebugFlag(["exec", "node", "--debug"])).toEqual({
    argv: ["exec", "node", "--debug"],
    debug: false,
  });
  expect(takeDebugFlag(["list", "--", "--debug"])).toEqual({
    argv: ["list", "--", "--debug"],
    debug: false,
  });
});
