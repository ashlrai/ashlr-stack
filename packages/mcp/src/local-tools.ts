/**
 * In-process handlers for the tools that are pure catalog reads.
 *
 * Every spawned `stack` call pays a fresh Node boot plus parsing the bundled
 * CLI (~200 ms). The `--json` forms of `stack_providers`,
 * `stack_templates_list` and `stack_recommend` read only the embedded
 * provider catalog — no project files, no Phantom, no network — so the server
 * builds the same report in-process through `@ashlr/stack-core/reports`, the
 * module the CLI commands themselves use. Anything stateful (`recommend` with
 * `save: true`, which writes a recipe into the project `cwd`) still spawns
 * the CLI unchanged, and non-JSON invocations spawn too so human-formatted
 * output stays the CLI's alone.
 */
export interface StackResult {
  stdout: string;
  stderr: string;
  code: number;
}

/**
 * Serve the call in-process when it is a JSON catalog read, or return
 * `undefined` so the caller spawns `stack` as usual. The returned stdout /
 * stderr / code match what the CLI process would have produced.
 */
export async function runCatalogTool(
  name: string,
  input: Record<string, unknown>,
): Promise<StackResult | undefined> {
  switch (name) {
    case "stack_providers": {
      if (input.json !== true) return undefined;
      const { buildProvidersReport, resolveProviderCategory, unknownCategoryMessage } =
        await import("@ashlr/stack-core/reports");
      let category: string | undefined;
      if (typeof input.category === "string" && input.category.trim()) {
        const match = resolveProviderCategory(input.category);
        if (!match) {
          return {
            stdout: `${JSON.stringify({ error: unknownCategoryMessage(input.category) })}\n`,
            stderr: "",
            code: 1,
          };
        }
        category = match;
      }
      return {
        stdout: `${JSON.stringify(await buildProvidersReport(category), null, 2)}\n`,
        stderr: "",
        code: 0,
      };
    }
    case "stack_templates_list": {
      if (input.json !== true) return undefined;
      const { buildTemplatesReport } = await import("@ashlr/stack-core/reports");
      return {
        stdout: `${JSON.stringify(await buildTemplatesReport(), null, 2)}\n`,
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
            stdout: `${JSON.stringify(built.output, null, 2)}\n`,
            stderr: "",
            code: 1,
          };
        }
        return { stdout: "", stderr: `${built.message}\n`, code: 1 };
      }
      return {
        stdout: `${JSON.stringify(built.output, null, 2)}\n`,
        stderr: "",
        code: 0,
      };
    }
    default:
      return undefined;
  }
}
