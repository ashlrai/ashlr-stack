#!/usr/bin/env node
// Session-start notice. If .stack.toml lists services, remind the agent to look.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

// A `[services.<name>]` table header: bare or quoted key, optional trailing
// comment. Sub-tables such as `[services.supabase.meta]` (written by legacy
// single-file configs) are not separate services, so a second dotted segment
// does not match.
const SERVICE_HEADER =
  /^\s*\[\s*services\s*\.\s*("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)\s*\]\s*(?:#.*)?$/;

/** Count the distinct services declared in a `.stack.toml` body. */
export function countServices(text) {
  const names = new Set();
  for (const line of text.split(/\r?\n/)) {
    const match = SERVICE_HEADER.exec(line);
    if (match) names.add(match[1].replace(/^(["'])(.*)\1$/, "$2"));
  }
  return names.size;
}

/** The notice to print, or "" when the file declares no services. */
export function noticeFor(text) {
  const services = countServices(text);
  if (services === 0) return "";
  const noun = services === 1 ? "service" : "services";
  return `[ashlr-stack] .stack.toml detected (${services} ${noun}). Run /stack:status for an overview.\n`;
}

function main() {
  let text = "";
  try {
    text = readFileSync(".stack.toml", "utf8");
  } catch {
    process.exit(0);
  }
  const notice = noticeFor(text);
  if (notice) process.stdout.write(notice);
}

const invoked = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invoked === import.meta.url) main();
