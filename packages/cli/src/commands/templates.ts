import { explainUnexpected } from "@ashlr/stack-core/errors";
import { formatJson } from "@ashlr/stack-core/json-file";
import { buildTemplatesReport, templatesLines } from "@ashlr/stack-core/reports";
import { listTemplates, loadTemplate } from "@ashlr/stack-core/templates";
import { defineCommand, runCommand } from "citty";
import { unknownTemplateMessage } from "../lib/not-in-stack.ts";
import { colors, intro, outro, outroError, outroErrorFrom, prompts, spinnerBridge } from "../ui.ts";

const templatesListCommand = defineCommand({
  meta: { name: "list", description: "List available templates." },
  args: {
    json: {
      type: "boolean",
      default: false,
      description: "Emit machine-readable JSON (schema ashlr.stack.templates/v1).",
    },
  },
  async run({ args }) {
    if (args.json) {
      process.stdout.write(formatJson(await buildTemplatesReport()));
      return;
    }
    intro("stack templates");
    const names = listTemplates();
    if (names.length === 0) {
      outro(colors.dim("No templates yet."));
      return;
    }
    for (const line of templatesLines(names, colors)) console.log(line);
  },
});

/** `stack templates` — list or apply starter templates. Bare `stack templates` runs `list`. */
export const templatesCommand = defineCommand({
  meta: { name: "templates", description: "List or apply starter stack templates." },
  // Bare `stack templates` runs `list`, so it takes the same options.
  args: templatesListCommand.args,
  subCommands: {
    list: templatesListCommand,
    apply: defineCommand({
      meta: {
        name: "apply",
        description: "Apply a template — runs `stack add` for each service listed.",
      },
      args: {
        name: { type: "positional", required: true, description: "Template name." },
        continueOnError: {
          type: "boolean",
          default: true,
          description: "Keep going when a single service fails (default: true).",
        },
      },
      async run({ args }) {
        const name = String(args.name);
        intro(`stack templates apply ${name}`);

        const template = await loadTemplate(name);
        if (!template) {
          outroError(unknownTemplateMessage(name));
          return;
        }

        // Loaded here, not at the top: `stack templates` (list) is the common
        // path, and the provisioning pipeline plus the Phantom client
        // (child_process) cost it about 7 ms per run for code it never calls.
        const [
          { emptyConfig, hasConfig, readConfig, serviceNameForProvider, writeConfig },
          { assertPhantomInstalled },
          { addService },
          { listProviderNames },
        ] = await Promise.all([
          import("@ashlr/stack-core/config"),
          import("@ashlr/stack-core/phantom"),
          import("@ashlr/stack-core/pipeline"),
          import("@ashlr/stack-core/providers"),
        ]);

        try {
          await assertPhantomInstalled();
        } catch (err) {
          outroErrorFrom(err);
          return;
        }

        // If there's no .stack.toml, seed one from the template up front so
        // subsequent addService calls have a place to write.
        if (!hasConfig()) {
          const seed = emptyConfig(name);
          await writeConfig({ ...seed, environments: template.environments ?? seed.environments });
        }

        const config = await readConfig();
        const available = new Set(listProviderNames());
        const order = Object.keys(template.services ?? {});

        const results: { name: string; status: "ok" | "skip" | "fail"; detail?: string }[] = [];

        for (const name of order) {
          const spec = template.services[name];
          if (!spec) continue;
          const providerName = spec.provider ?? name;

          if (!available.has(providerName)) {
            results.push({ name, status: "skip", detail: "provider not registered" });
            continue;
          }
          if (serviceNameForProvider(config, providerName)) {
            results.push({ name, status: "skip", detail: "already in stack" });
            continue;
          }

          const spinner = prompts.spinner();
          spinner.start(`Adding ${name}…`);
          try {
            const result = await addService({
              providerName,
              interactive: process.stdout.isTTY === true,
              ...spinnerBridge(spinner, `Adding ${name}…`),
            });
            spinner.stop(
              `${colors.green("●")} ${name} → ${result.displayName} (${result.resourceId})`,
            );
            results.push({ name, status: "ok" });
          } catch (err) {
            const detail = explainUnexpected(err);
            spinner.stop(colors.red(`✗ ${name} failed: ${detail}`));
            results.push({ name, status: "fail", detail });
            if (!args.continueOnError) break;
          }
        }

        console.log();
        const ok = results.filter((r) => r.status === "ok").length;
        const skip = results.filter((r) => r.status === "skip").length;
        const fail = results.filter((r) => r.status === "fail").length;
        if (fail > 0) {
          const failed = results.filter((r) => r.status === "fail").map((r) => r.name);
          outroError(
            `${ok} added, ${skip} skipped, ${fail} failed (${failed.join(", ")}; reasons above). Fix the cause, then run \`stack templates apply ${name}\` again; services already added are skipped.`,
          );
        } else {
          outro(colors.green(`${ok} added, ${skip} skipped.`));
        }
      },
    }),
  },
  // citty also calls this parent `run` after a matched subcommand, so
  // only fall through to `list` when no subcommand was given.
  async run({ rawArgs }) {
    if (rawArgs.some((a) => !a.startsWith("-"))) return;
    await runCommand(templatesListCommand, { rawArgs });
  },
});
