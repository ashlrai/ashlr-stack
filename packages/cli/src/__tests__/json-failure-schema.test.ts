import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli, tmpDirs } from "./_cli.ts";

const newTmp = tmpDirs();

/**
 * Every `--json` failure carries `schema: "ashlr.stack.error/v1"` so an agent
 * can tell a failure from a report by `schema` alone, whichever command
 * refused. `error` stays the actionable one-liner.
 */
function failure(args: string[], dir: string) {
  const home = mkdtempSync(join(tmpdir(), "stack-home-"));
  const { stdout, code } = runCli(args, dir, { HOME: home, STACK_NO_UPDATE_CHECK: "1" });
  const line = stdout.trim().split("\n")[0] ?? "";
  return { code, payload: JSON.parse(line) as { schema?: string; error?: string } };
}

describe("--json failures are typed", () => {
  const cases: Array<[string, string[], RegExp]> = [
    ["info without a project", ["info", "supabase", "--json"], /stack init/],
    ["remove without a project", ["remove", "supabase", "--json"], /stack init/],
    ["deps without a project", ["deps", "--json"], /stack init/],
    ["providers with a bad category", ["providers", "--category", "nope", "--json"], /categor/i],
    ["onboard with an unknown client", ["onboard", "--client", "nope", "--json"], /stack onboard/],
    ["an unknown flag", ["list", "--jsn", "--json"], /--jsn/],
    ["an unknown command", ["bogus", "--json"], /stack --help|Unknown command/],
  ];
  for (const [name, args, needle] of cases) {
    it(name, () => {
      const { code, payload } = failure(args, newTmp("stack-json-"));
      expect(code).toBe(1);
      expect(payload.schema).toBe("ashlr.stack.error/v1");
      expect(payload.error).toMatch(needle);
    });
  }
});
