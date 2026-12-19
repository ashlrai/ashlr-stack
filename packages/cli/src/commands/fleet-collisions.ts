import { errorMessage } from "@ashlr/stack-core/errors";
import { defineCommand } from "citty";
import { EXIT_CODES } from "../exit-codes.ts";
import { readFleetText } from "../lib/fleet-jsonl.ts";

/** One repository per snapshot; duplicate PR/file rows must not inflate heat. */
export function collectFleetCollisions(input: unknown) {
  if (!Array.isArray(input)) throw new Error("Expected a gh PR JSON array");
  const files = new Map<string, Set<number>>();
  for (const pr of input) {
    if (
      !pr ||
      !Number.isSafeInteger(pr.number) ||
      pr.number <= 0 ||
      !["OPEN", "CLOSED", "MERGED"].includes(pr.state) ||
      !["CONFLICTING", "MERGEABLE", "UNKNOWN"].includes(pr.mergeable) ||
      !Array.isArray(pr.files) ||
      !pr.files.every(
        (file: { path?: unknown } | null) =>
          file && typeof file.path === "string" && file.path.length > 0,
      )
    )
      throw new Error("Expected number, state, mergeable and files[].path for every PR");
    if (pr.state !== "OPEN" || pr.mergeable !== "CONFLICTING") continue;
    // GitHub reports touched files, not conflict hunks: these are coordination hotspots.
    for (const { path } of pr.files) {
      const prs = files.get(path) ?? new Set<number>();
      prs.add(pr.number);
      files.set(path, prs);
    }
  }
  return {
    schemaVersion: 1,
    files: [...files]
      .map(([path, prs]) => ({
        path,
        prCount: prs.size,
        prs: [...prs].sort((a, b) => a - b),
      }))
      .sort((a, b) => b.prCount - a.prCount || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
}

/** The command that produces the input this report expects. */
const PRODUCER = "gh pr list --repo <owner/repo> --state all --json number,state,mergeable,files";

export const fleetCollisionsCommand = defineCommand({
  meta: {
    name: "fleet-collisions",
    description: "Rank touched files by open conflicting PR count from one repository's gh JSON.",
  },
  args: {
    file: { type: "string", description: "Input JSON file; omit or use - for stdin." },
    json: { type: "boolean", description: "Emit schemaVersion 1 JSON (also the default)." },
  },
  async run({ args }) {
    const fail = (message: string) => {
      console.error(`fleet-collisions: ${message}`);
      process.exitCode = EXIT_CODES.ERROR;
    };
    let text: string;
    const fromFile = args.file && args.file !== "-";
    if (fromFile) {
      const source = await readFleetText(args.file);
      if (source.status !== "ok") {
        fail(
          source.status === "missing"
            ? `cannot read ${args.file}: it does not exist. Generate the input with \`${PRODUCER} > prs.json\`, then pass --file prs.json.`
            : `cannot read ${args.file}. Check the path and permissions, or regenerate it with \`${PRODUCER}\`.`,
        );
        return;
      }
      text = source.text;
    } else {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
      text = Buffer.concat(chunks).toString("utf8");
    }
    const from = fromFile ? args.file : "stdin";
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      fail(`${from} is not valid JSON. Expected the output of \`${PRODUCER}\`.`);
      return;
    }
    try {
      console.log(JSON.stringify(collectFleetCollisions(input)));
    } catch (err) {
      fail(
        `${from} is not the shape this report needs (${errorMessage(err)}). Expected the output of \`${PRODUCER}\`.`,
      );
    }
  },
});

/** Share validation and output with the top-level command, including its error path. */
export const fleetCollisionsSubcommand = defineCommand({
  ...fleetCollisionsCommand,
  meta: { ...fleetCollisionsCommand.meta, name: "collisions" },
});
