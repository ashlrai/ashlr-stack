/**
 * In-process handlers for the tools that are pure local reads.
 *
 * Every spawned `stack` call pays a fresh Node boot plus parsing the bundled
 * CLI (~200 ms). The `--json` forms of `stack_providers`,
 * `stack_templates_list`, `stack_recommend`, `stack_list`, `stack_deps` and
 * `stack_projects_list` read only the embedded provider catalog, the
 * project config and the local registry — no Phantom, no network — and
 * `stack_env_show` / `stack_env_diff` / `stack_status` / `stack_info` add `phantom` reads — so the
 * server builds the same report in-process through
 * `@ashlr/stack-core/reports` (and `/status`), the modules the CLI commands use.
 * `stack_scan` is always a `scan --json` call — its only argv is the path and
 * confidence, and `buildScanReport` in `@ashlr/stack-core/detect-source` is
 * the same pipeline the CLI runs.
 * Anything stateful (`recommend` with `save: true`, which writes a recipe
 * into the project `cwd`) still spawns the CLI unchanged. Non-JSON
 * `stack_list`, `stack_status`, `stack_providers`, `stack_templates_list`,
 * `stack_deps`, `stack_projects_list`, `stack_env_show` and `stack_env_diff` render the CLI's text in-process
 * through the renderers the commands use (`@ashlr/stack-core/list`, `/human`,
 * `/reports`); other non-JSON invocations spawn.
 */

// Static, not `await import()`: cwd.ts already loads errors.ts on the server's
// startup path, so a dynamic import saved nothing. It only made errors.ts a
// split entry point as well as part of a shared chunk, and on Bun 1.2.0 (the
// oldest supported) that build emitted a chunk exporting `fsError` twice,
// which Node refuses to load.
import { jsonError } from "@ashlr/stack-core/errors";

interface StackResult {
  stdout: string;
  stderr: string;
  code: number;
}

/**
 * A command's human text as the spawned CLI printed it on a pipe: the intro
 * banner (clack's `intro` with colors off), then one line per `console.log`,
 * then the closing line when the command ends with clack's `outro`.
 */
function humanText(title: string, lines: string[], outro?: string): string {
  const body = lines.map((line) => `${line}\n`).join("");
  return `┌   ${title} \n${body}${outro === undefined ? "" : `│\n└  ${outro}\n\n`}`;
}

/**
 * Serve the call in-process when it is a JSON catalog read, or return
 * `undefined` so the caller spawns `stack` as usual. The returned stdout /
 * stderr / code match what the CLI process would have produced. `cwd` is the
 * tool call's validated project directory (what the spawned `stack` would
 * have run in); undefined means the server's own working directory.
 */
export async function runCatalogTool(
  name: string,
  input: Record<string, unknown>,
  cwd?: string,
): Promise<StackResult | undefined> {
  // Loaded per call, not at server start: json-file also holds the config
  // read/write helpers, whose node:fs/promises import loads readline and
  // the fs watchers (about 11 internal modules) before any tool is called.
  const { formatJson } = await import("./entry-json-file.ts");
  switch (name) {
    case "stack_scan": {
      // Every stack_scan call is `scan --json` — a pure read with no prompts.
      const { buildScanReport } = await import("@ashlr/stack-core/detect-source");
      const result = await buildScanReport(String(input.path ?? "."), {
        confidence: input.confidence === undefined ? undefined : String(input.confidence),
        cwd,
      });
      // The CLI's --json error path: the message on stderr, exit 1.
      if (!result.ok) return { stdout: "", stderr: `${result.problem}\n`, code: 1 };
      return {
        stdout: formatJson({ hits: result.hits }),
        stderr: "",
        code: 0,
      };
    }
    case "stack_providers": {
      const {
        buildProvidersReport,
        providersLines,
        resolveProviderCategory,
        unknownCategoryMessage,
      } = await import("@ashlr/stack-core/reports");
      let category: string | undefined;
      if (typeof input.category === "string" && input.category.trim()) {
        const match = resolveProviderCategory(input.category);
        if (!match) {
          // Human text: the CLI owns its error rendering and exit code.
          if (input.json !== true) return undefined;
          return {
            stdout: `${JSON.stringify({ error: unknownCategoryMessage(input.category) })}\n`,
            stderr: "",
            code: 1,
          };
        }
        category = match;
      }
      const report = await buildProvidersReport(category);
      return {
        stdout:
          input.json === true
            ? formatJson(report)
            : humanText("stack providers", providersLines(report)),
        stderr: "",
        code: 0,
      };
    }
    case "stack_templates_list": {
      const { buildTemplatesReport, templatesLines } = await import("@ashlr/stack-core/reports");
      const report = await buildTemplatesReport();
      if (input.json === true) return { stdout: formatJson(report), stderr: "", code: 0 };
      // An empty catalog is the CLI's own closing line; a bundle always has templates.
      if (report.total === 0) return undefined;
      return {
        stdout: humanText("stack templates", templatesLines(report.templates.map((t) => t.name))),
        stderr: "",
        code: 0,
      };
    }
    case "stack_recommend": {
      // `save` writes .stack/recipes/ inside the validated cwd — keep it on
      // the CLI, which owns that side effect.
      if (input.save === true) return undefined;
      const { buildRecommendReport } = await import("@ashlr/stack-core/reports");
      const built = buildRecommendReport({
        query: String(input.query ?? ""),
        k: input.k === undefined || input.k === null ? undefined : String(input.k),
        category: typeof input.category === "string" ? input.category : undefined,
      });
      if (!built.ok) {
        if (built.reason === "query") {
          return {
            stdout: formatJson(built.output),
            stderr: "",
            code: 1,
          };
        }
        return { stdout: "", stderr: `${built.message}\n`, code: 1 };
      }
      return {
        stdout: formatJson(built.output),
        stderr: "",
        code: 0,
      };
    }
    case "stack_list": {
      const { readConfig } = await import("./entry-config.ts");
      if (input.json !== true) {
        // Human text: same lines the CLI prints on a pipe. A failed read
        // spawns the CLI so its error rendering and exit code stay its own.
        try {
          const { listLines } = await import("@ashlr/stack-core/list");
          const lines = listLines(await readConfig(cwd));
          return { stdout: `${lines.join("\n")}\n`, stderr: "", code: 0 };
        } catch {
          return undefined;
        }
      }
      const { buildListReport } = await import("@ashlr/stack-core/list");
      try {
        const config = await readConfig(cwd);
        return {
          stdout: formatJson(buildListReport(config)),
          stderr: "",
          code: 0,
        };
      } catch (err) {
        // The CLI's --json read failure: an ashlr.stack.error/v1 payload on
        // stdout and exit 1 (list.ts's exitWithJsonError).
        return {
          stdout: `${JSON.stringify(jsonError(err))}\n`,
          stderr: "",
          code: 1,
        };
      }
    }
    case "stack_deps": {
      const { readConfig } = await import("./entry-config.ts");
      const { buildDepsReport, depsHuman } = await import("@ashlr/stack-core/reports");
      try {
        const config = await readConfig(cwd);
        const report = await buildDepsReport(config);
        if (input.json !== true) {
          const body = depsHuman(report, config);
          return { stdout: humanText("stack deps", body.lines, body.outro), stderr: "", code: 0 };
        }
        return { stdout: formatJson(report), stderr: "", code: 0 };
      } catch (err) {
        // Human text: a failed read spawns the CLI for its own error output.
        if (input.json !== true) return undefined;
        // deps.ts's --json read failure: ashlr.stack.error/v1 on stdout, exit 1.
        return { stdout: `${JSON.stringify(jsonError(err))}\n`, stderr: "", code: 1 };
      }
    }
    case "stack_projects_list": {
      const { buildProjectsReport, projectsHuman } = await import("@ashlr/stack-core/reports");
      if (input.json === true) {
        return { stdout: formatJson(await buildProjectsReport()), stderr: "", code: 0 };
      }
      // Human text; an unreadable registry spawns the CLI for its error output.
      const report = await buildProjectsReport().catch(() => undefined);
      if (!report) return undefined;
      const body = projectsHuman(report.projects);
      return { stdout: humanText("stack projects", body.lines, body.outro), stderr: "", code: 0 };
    }
    case "stack_status": {
      // The same load and report the CLI's `status` builds, minus a Node boot
      // per call. Phantom probes still spawn `phantom`, as before.
      const { buildStatusReport, defaultStatusDeps, loadStatus } = await import(
        "@ashlr/stack-core/status"
      );
      if (input.json !== true) {
        // Human text; a failed config read spawns the CLI for its error output.
        try {
          const { statusLines } = await import("@ashlr/stack-core/human");
          const lines = statusLines(await loadStatus(defaultStatusDeps(cwd)));
          return { stdout: `${lines.join("\n")}\n`, stderr: "", code: 0 };
        } catch {
          return undefined;
        }
      }
      try {
        const loaded = await loadStatus(defaultStatusDeps(cwd));
        return {
          stdout: formatJson(
            buildStatusReport({
              config: loaded.config,
              ...(loaded.projectRoot ? { projectRoot: loaded.projectRoot } : {}),
              phantomInstalled: loaded.phantomInstalled,
              secretCount: loaded.secretCount,
              ...(loaded.secretCountError ? { secretCountError: loaded.secretCountError } : {}),
              ...(loaded.installedError ? { installedError: loaded.installedError } : {}),
            }),
          ),
          stderr: "",
          code: 0,
        };
      } catch (err) {
        // status.ts's --json read failure: ashlr.stack.error/v1 on stdout, exit 1.
        return { stdout: `${JSON.stringify(jsonError(err))}\n`, stderr: "", code: 1 };
      }
    }
    case "stack_info": {
      if (input.json !== true) return undefined;
      const { buildInfoJson } = await import("@ashlr/stack-core/reports");
      const { payload, exitCode } = await buildInfoJson(String(input.service), cwd);
      return {
        stdout: exitCode === 0 ? formatJson(payload) : `${JSON.stringify(payload)}\n`,
        stderr: "",
        code: exitCode,
      };
    }
    case "stack_env_show":
    case "stack_env_diff": {
      const { buildEnvHuman, buildEnvJson } = await import("@ashlr/stack-core/reports");
      if (input.json !== true) {
        // Human text for a readable project and an installed Phantom; anything
        // else spawns the CLI for its own error output.
        const body = await buildEnvHuman({
          kind: name === "stack_env_show" ? "show" : "diff",
          cwd,
        }).catch(() => undefined);
        if (!body) return undefined;
        return {
          stdout: humanText(body.title, body.lines, body.outro),
          stderr: "",
          code: body.ok ? 0 : 1,
        };
      }
      const { payload, exitCode } = await buildEnvJson({
        kind: name === "stack_env_show" ? "show" : "diff",
        cwd,
      });
      return {
        stdout: "error" in payload ? `${JSON.stringify(payload)}\n` : formatJson(payload),
        stderr: "",
        code: exitCode,
      };
    }
    default:
      return undefined;
  }
}
