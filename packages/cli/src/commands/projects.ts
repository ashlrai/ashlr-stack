import { resolve } from "node:path";
import { formatJson } from "@ashlr/stack-core/json-file";
import { findProjectsByName, registerProject, unregisterProject } from "@ashlr/stack-core/registry";
import { buildProjectsReport, projectsHuman } from "@ashlr/stack-core/reports";
import { defineCommand, runCommand } from "citty";
import { EXIT_CODES } from "../exit-codes.ts";
import { noConfigMessage } from "../lib/not-in-stack.ts";
import { colors, intro, outro, outroError } from "../ui.ts";

/**
 * `stack projects` — work across every Stack-enabled project on this machine.
 *
 *   stack projects list
 *   stack projects register   (register the current cwd)
 *   stack projects remove <name|path>
 *   stack projects where <name>
 */

/** Two registered projects share a name: say which, and how to be specific. */
function ambiguousMessage(name: string, paths: string[], fix: string): string {
  const list = paths.map((p) => `  ${p}`).join("\n");
  return `More than one registered project is named "${name}":\n${list}\nNothing changed. ${fix}`;
}

const projectsListCommand = defineCommand({
  meta: { name: "list", description: "List every Stack-enabled project on this machine." },
  args: {
    json: {
      type: "boolean",
      default: false,
      description: "Emit machine-readable JSON (schema ashlr.stack.projects/v1).",
    },
  },
  async run({ args }) {
    if (args.json) {
      process.stdout.write(formatJson(await buildProjectsReport()));
      return;
    }
    intro("stack projects");
    const body = projectsHuman((await buildProjectsReport()).projects, colors);
    for (const line of body.lines) console.log(line);
    if (body.outro) outro(colors.dim(body.outro));
  },
});

export const projectsCommand = defineCommand({
  meta: {
    name: "projects",
    description: "Manage the cross-project registry at ~/.stack/projects.json.",
  },
  // Bare `stack projects` runs `list`, so it takes the same options.
  args: projectsListCommand.args,
  subCommands: {
    list: projectsListCommand,
    register: defineCommand({
      meta: { name: "register", description: "Register the current directory in the registry." },
      async run() {
        intro("stack projects register");
        const entry = await registerProject(process.cwd());
        if (!entry) {
          outroError(noConfigMessage());
          return;
        }
        outro(colors.green(`Registered ${entry.name} (${entry.project_id}).`));
      },
    }),
    remove: defineCommand({
      meta: {
        name: "remove",
        description: "Remove a project from the registry (does not delete files).",
      },
      args: {
        target: {
          type: "positional",
          required: true,
          description: "Project name or absolute path.",
        },
      },
      async run({ args }) {
        intro("Run `stack projects remove <path>` with the full path of the one you mean.");
        const target = String(args.target);
        // A registered name first, then the argument as a path (absolute or
        // relative to cwd). Only claim success when an entry was dropped.
        const byName = await findProjectsByName(target);
        if (byName.length > 1) {
          outroError(
            ambiguousMessage(
              target,
              byName.map((p) => p.path),
              "Run `stack projects remove <path>` with the full path of the one you mean.",
            ),
          );
          return;
        }
        const removed = await unregisterProject(byName[0]?.path ?? resolve(target));
        if (!removed) {
          outroError(
            `No registered project matches "${target}". Run \`stack projects list\` for names and paths.`,
          );
          return;
        }
        outro(colors.green(`Removed ${target} from registry.`));
      },
    }),
    where: defineCommand({
      meta: { name: "where", description: "Print the path of a registered project." },
      args: {
        name: { type: "positional", required: true, description: "Project name." },
      },
      async run({ args }) {
        const name = String(args.name);
        const matches = await findProjectsByName(name);
        if (matches.length > 1) {
          process.exitCode = EXIT_CODES.ERROR;
          console.error(
            ambiguousMessage(
              name,
              matches.map((p) => p.path),
              "Use the path from the list above, or `stack projects remove <path>` for a stale one.",
            ),
          );
          return;
        }
        const project = matches[0];
        if (!project) {
          process.exitCode = EXIT_CODES.ERROR;
          console.error(
            `No registered project named "${args.name}". Run \`stack projects list\` for names and paths.`,
          );
          return;
        }
        console.log(project.path);
      },
    }),
  },
  // Bare `stack projects` means `stack projects list` (see env.ts).
  async run({ rawArgs }) {
    if (rawArgs.some((a) => !a.startsWith("-"))) return;
    await runCommand(projectsListCommand, { rawArgs });
  },
});
