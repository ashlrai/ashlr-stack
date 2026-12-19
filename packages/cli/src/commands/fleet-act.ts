import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { isEnoent } from "@ashlr/stack-core/errors";
import { defineCommand } from "citty";
import { fleetRunsPath } from "../lib/fleet-jsonl.ts";

type Action =
  | { verb: "pause" | "resume"; lane: string }
  | { verb: "kill"; job: string }
  | { verb: "reassign"; job: string; lane: string }
  | { verb: "slots"; lane: string; slots: number }
  | { verb: "steer"; job: string; message: string };

/** Closed v1 schema: reject unrelated fields and never interpolate input into a shell. */
export function validateFleetAction(input: Record<string, unknown>): Action {
  const fields: Record<string, string[]> = {
    pause: ["lane"],
    resume: ["lane"],
    kill: ["job"],
    reassign: ["job", "lane"],
    slots: ["lane", "slots"],
    steer: ["job", "message"],
  };
  const verb = input.verb;
  const allowed =
    typeof verb === "string" && Object.hasOwn(fields, verb) ? fields[verb] : undefined;
  if (!allowed)
    throw new Error(
      "Expected a fleet action verb — pause, resume, kill, reassign, slots or steer — for example `stack fleet-act slots --lane devin --slots 2`.",
    );
  const extra = Object.keys(input).filter((key) => key !== "verb" && !allowed.includes(key));
  if (extra.length > 0)
    throw new Error(
      `Unexpected field${extra.length === 1 ? "" : "s"} for ${verb}: ${extra.join(", ")}. ${verb} takes: ${allowed.join(", ")}.`,
    );
  for (const key of allowed) {
    const value = input[key];
    if (key === "slots") {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
        throw new Error("slots must be a nonnegative integer, for example `--slots 2`.");
    } else if (key === "message") {
      if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > 4096 ||
        [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
      )
        throw new Error(
          'message must contain 1–4096 characters without control characters. Pass it with `--message "..."`.',
        );
    } else if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)) {
      throw new Error(
        `${key} must be a 1–128 character identifier (letters, digits, underscore, hyphen). Pass it with \`--${key} <value>\`.`,
      );
    }
  }
  return { ...input } as Action;
}

/** The journal is the request outbox, not evidence of dispatcher execution. */
export async function requestFleetAction(
  input: Record<string, unknown>,
  options: { queue?: string; apply?: boolean; dryRun?: boolean } = {},
) {
  const action = validateFleetAction(input);
  if (options.apply && options.dryRun)
    throw new Error(
      "Use either --apply or --dry-run, not both (dry-run previews; --apply writes the request).",
    );
  const record = {
    schemaVersion: 1,
    requestId: randomUUID(),
    requestedAt: new Date().toISOString(),
    status: options.apply ? "requested" : "dry-run",
    action,
  };
  if (options.apply) {
    const queue = options.queue ?? fleetRunsPath("queue");
    await mkdir(queue, { recursive: true, mode: 0o700 });
    // One append per record, no read/modify/write; refuse symlink destinations.
    // O_NOFOLLOW is a no-op on Windows, and file.stat() follows the link.
    const auditPath = join(queue, "fleet-act.audit.jsonl");
    try {
      const existing = await lstat(auditPath);
      if (existing.isSymbolicLink() || !existing.isFile())
        throw new Error(
          `Fleet audit destination ${auditPath} is not a regular file; remove or replace it, then retry.`,
        );
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }
    const file = await open(
      auditPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      const opened = await lstat(auditPath);
      if (opened.isSymbolicLink() || !opened.isFile())
        throw new Error(
          `Fleet audit destination ${auditPath} is not a regular file; remove or replace it, then retry.`,
        );
      await file.writeFile(`${JSON.stringify(record)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
  }
  return record;
}

export const fleetActCommand = defineCommand({
  meta: {
    name: "fleet-act",
    description:
      "Preview fleet requests; --apply appends a v1 audit request for a dispatcher consumer.",
  },
  args: {
    verb: {
      type: "positional",
      required: true,
      description: "pause, resume, kill, reassign, slots or steer.",
    },
    lane: { type: "string", description: "Lane identifier (pause/resume/reassign/slots)." },
    job: { type: "string", description: "Job identifier (kill/reassign/steer)." },
    slots: { type: "string", description: "Nonnegative integer target (slots)." },
    message: { type: "string", description: "Steering text; never include secrets (steer)." },
    queue: { type: "string", description: "Queue directory (default: ~/.ashlr-runs/queue)." },
    apply: {
      type: "boolean",
      description: "Append request to fleet-act.audit.jsonl; does not execute it.",
    },
    dryRun: { type: "boolean", description: "Preview without writing (default)." },
    json: { type: "boolean", description: "Emit schemaVersion 1 JSON." },
  },
  async run({ args }) {
    if (args._.length !== 1)
      throw new Error(
        "Expected exactly one fleet action verb. Usage: `stack fleet-act <pause|resume|kill|reassign|slots|steer> [--lane|--job|--slots|--message <value>]` (see `stack fleet-act --help`).",
      );
    const input: Record<string, unknown> = { verb: args.verb };
    for (const key of ["lane", "job", "slots", "message"] as const) {
      if (args[key] !== undefined)
        input[key] =
          key === "slots"
            ? /^(0|[1-9]\d*)$/.test(args[key]!)
              ? Number(args[key])
              : Number.NaN
            : args[key];
    }
    const record = await requestFleetAction(input, args);
    console.log(
      args.json
        ? JSON.stringify(record)
        : `${record.status}: ${record.action.verb} (${record.requestId})`,
    );
  },
});
