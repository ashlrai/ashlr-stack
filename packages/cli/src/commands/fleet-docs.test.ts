import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

interface FleetCommand {
  meta?: { name?: string };
  args?: Record<string, { type?: string }>;
}

const commandsDir = import.meta.dir;
const docPath = resolve(commandsDir, "../../../../docs/fleet-commands.md");
const doc = readFileSync(docPath, "utf8");

const files = readdirSync(commandsDir)
  .filter((name) => /^fleet-.+\.ts$/.test(name) && !name.endsWith(".test.ts"))
  .sort();

test("fleet command sources exist to document", () => {
  expect(files.length).toBeGreaterThan(0);
});

for (const file of files) {
  const name = file.replace(/\.ts$/, "");
  test(`docs/fleet-commands.md lists ${name} and its flags`, async () => {
    const mod = (await import(`./${file}`)) as Record<string, unknown>;
    const candidates = Object.values(mod).filter(
      (value): value is FleetCommand =>
        typeof value === "object" && value !== null && (value as FleetCommand).meta?.name === name,
    );
    expect(candidates).toHaveLength(1);
    const command = candidates[0]!;
    expect(doc).toContain(`\`${name}\``);
    for (const [key, arg] of Object.entries(command.args ?? {})) {
      if (arg.type === "positional") continue;
      expect(doc).toContain(`--${key}`);
    }
  });
}

test("docs/fleet-commands.md describes the fleet-gc classes, bases and default thresholds", () => {
  const source = readFileSync(resolve(commandsDir, "../lib/fleet-gc.ts"), "utf8");
  const section = doc.split("\n## Worktree GC report\n")[1]?.split("\n## ")[0] ?? "";
  expect(section).not.toBe("");
  const literals = (typeName: string) => {
    const decl = source.match(new RegExp(`type ${typeName} =([^;]+);`))?.[1] ?? "";
    return [...decl.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  };
  const classes = literals("GcClass");
  const bases = literals("GcBasis");
  expect(classes).toEqual(["preserve", "collect-candidate"]);
  expect(bases.length).toBeGreaterThan(0);
  for (const name of [...classes, ...bases]) expect(section).toContain(`\`${name}\``);
  const reapDefault = source.match(/options\.reapIdleHours \?\? (\d+)/)?.[1];
  const emptyDefault = source.match(/options\.emptyIdleHours \?\? (\d+)/)?.[1];
  expect(section).toContain(`\`--reapIdleHours\` (default ${reapDefault})`);
  expect(section).toContain(`\`--emptyIdleHours\` (default ${emptyDefault})`);
  // The report never mutates; the doc must not promise a delete or quarantine mode.
  expect(section).toContain("there is no delete or quarantine mode");
});
