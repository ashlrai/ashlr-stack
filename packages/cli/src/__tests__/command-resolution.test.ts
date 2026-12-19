import { describe, expect, test } from "bun:test";
import { defineCommand } from "citty";
import {
  describeUsageError,
  resolveSubCommandChain,
  unknownCommandHint,
  unknownHelpCommand,
} from "../lib/unknown-flags.ts";

const leaf = (args = {}, meta: Record<string, unknown> = {}) =>
  defineCommand({ meta: { name: "x", ...meta }, args, run() {} });

const env = defineCommand({
  meta: { name: "env" },
  subCommands: { show: leaf(), pull: leaf({}, { alias: "fetch" }) },
});
const root = defineCommand({
  meta: { name: "stack" },
  subCommands: { add: leaf(), env, list: leaf(), doctor: leaf() },
});

describe("resolveSubCommandChain", () => {
  test("resolves to the deepest command and remembers its parent", async () => {
    const r = await resolveSubCommandChain(root, ["env", "show", "--json"]);
    expect(r.target).toBe((await (env.subCommands as Record<string, unknown>).show) as never);
    expect(r.parent).toBe(env);
    expect(r.missing).toBeUndefined();
  });

  test("options before the subcommand name are skipped when finding it", async () => {
    const r = await resolveSubCommandChain(root, ["--json", "env"]);
    expect(r.target).toBe(env);
  });

  test("an unknown name comes back as missing, with the command it was typed under", async () => {
    const r = await resolveSubCommandChain(root, ["env", "shw"]);
    expect(r.missing).toBe("shw");
    expect(r.target).toBe(env);
  });

  test("a subcommand is found through its meta alias", async () => {
    const r = await resolveSubCommandChain(root, ["env", "fetch"]);
    expect(r.missing).toBeUndefined();
    expect(r.parent).toBe(env);
  });

  test("everything after a bare -- is passthrough, never a subcommand", async () => {
    const r = await resolveSubCommandChain(root, ["--", "nonsense"]);
    expect(r.target).toBe(root);
    expect(r.missing).toBeUndefined();
  });

  test("no subcommand token resolves to the command itself", async () => {
    expect((await resolveSubCommandChain(root, [])).target).toBe(root);
    expect((await resolveSubCommandChain(root, ["--help"])).target).toBe(root);
  });
});

describe("unknownCommandHint", () => {
  test("a typo points at the nearest real command", async () => {
    expect(await unknownCommandHint(root, "lst", "stack")).toBe(
      "Did you mean `stack list`? Run `stack --help` to list commands.",
    );
  });

  test("a verb from another CLI maps to its Stack equivalent at the top level", async () => {
    expect(await unknownCommandHint(root, "install", "stack")).toBe(
      "Did you mean `stack add <provider>`? Run `stack --help` to list commands.",
    );
    expect(await unknownCommandHint(root, "rm", "stack")).toContain("stack remove <provider>");
  });

  test("those verb aliases are not offered under a nested command", async () => {
    expect(await unknownCommandHint(env, "install", "stack env")).toBe(
      "Use one of: show, pull. Run `stack env --help` for details.",
    );
  });

  test("a name near nothing just says where to list commands", async () => {
    expect(await unknownCommandHint(root, "zzzzzzzzzz", "stack")).toBe(
      "Run `stack --help` to list commands.",
    );
  });
});

describe("describeUsageError", () => {
  test("appends a usage line built from the positionals, optional ones bracketed", async () => {
    const cmd = leaf({
      url: { type: "positional", required: true },
      dir: { type: "positional", required: false },
      json: { type: "boolean" },
    });
    expect(
      await describeUsageError("Missing required positional argument: URL", cmd, "stack clone"),
    ).toBe(
      "Missing required positional argument: URL. Usage: `stack clone <URL> [DIR]`. Run `stack clone --help` for details.",
    );
  });

  test("a required option is part of the usage line", async () => {
    const cmd = leaf({ platform: { type: "string", required: true }, json: { type: "boolean" } });
    expect(
      await describeUsageError("Missing required argument: --platform", cmd, "stack sync"),
    ).toBe(
      "Missing required argument: --platform. Usage: `stack sync --platform <platform>`. Run `stack sync --help` for details.",
    );
  });

  test("a command with no positionals gets no usage line", async () => {
    expect(
      await describeUsageError("Bad thing", leaf({ json: { type: "boolean" } }), "stack list"),
    ).toBe("Bad thing. Run `stack list --help` for details.");
  });
});

describe("unknownHelpCommand", () => {
  test("finds the first unknown name on the way to a help target", async () => {
    expect(await unknownHelpCommand(root, ["nope"])).toEqual({ name: "nope", command: "stack" });
    expect(await unknownHelpCommand(root, ["env", "nope"])).toEqual({
      name: "nope",
      command: "stack env",
    });
  });

  test("a known path, flags only, or text after -- is not an unknown command", async () => {
    expect(await unknownHelpCommand(root, ["env", "show"])).toBeNull();
    expect(await unknownHelpCommand(root, ["--json"])).toBeNull();
    expect(await unknownHelpCommand(root, ["--", "nope"])).toBeNull();
  });

  test("inherited object keys are not commands", async () => {
    expect(await unknownHelpCommand(root, ["constructor"])).toEqual({
      name: "constructor",
      command: "stack",
    });
  });
});
