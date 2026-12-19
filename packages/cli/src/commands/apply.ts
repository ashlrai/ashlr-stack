import { wirePhantomForRecipe } from "@ashlr/stack-core/ai/phantom-wire";
import { type Recipe, listRecipes, readRecipe } from "@ashlr/stack-core/ai/recipe";
import { findProviderRef } from "@ashlr/stack-core/catalog";
import { hasConfig } from "@ashlr/stack-core/config";
import { explainUnexpected } from "@ashlr/stack-core/errors";
import { defineCommand } from "citty";
import { requirePhantom } from "../lib/phantom-preflight.ts";
import { provisionProviders } from "../lib/provision-loop.ts";
import { colors, intro, outro, outroError, outroErrorFrom, prompts } from "../ui.ts";

/**
 * `stack apply [recipe-id]` — replay a frozen Recipe through the add pipeline,
 * then report which declared secrets are in the Phantom vault (and which are
 * missing) and drop webhook stubs. The real values come from `stack add`;
 * apply never writes placeholders to the vault.
 *
 * recommendation → TOML → `apply` → provisioned stack.
 */
export const applyCommand = defineCommand({
  meta: {
    name: "apply",
    description:
      "Apply a saved recipe: provision each provider, check its secrets in Phantom, and add webhook stubs.",
  },
  args: {
    recipeId: {
      type: "positional",
      required: false,
      description: "Recipe id (filename stem in .stack/recipes). Omit for picker.",
    },
    noWire: {
      type: "boolean",
      default: false,
      description: "Skip the Phantom vault check and webhook stubs.",
    },
    noRollback: {
      type: "boolean",
      default: false,
      description:
        "On partial failure, leave successfully-added services in .stack.toml instead of rolling them back.",
    },
    dryRun: {
      type: "boolean",
      default: false,
      description: "Preview provisioning and wiring without making changes.",
    },
  },
  async run({ args }) {
    intro(`stack apply${args.noWire ? colors.dim(" (no-wire)") : ""}`);

    // Resolve the recipe first: a mistyped id must not leave a .stack.toml
    // and a registry entry behind.
    const recipe = await pickRecipe(args.recipeId ? String(args.recipeId) : undefined);
    if (!recipe) return; // pickRecipe already surfaced the error.

    if (args.dryRun) {
      console.log(`  recipe   ${recipe.id}`);
      await provisionProviders(recipe.providers, { rollback: false, dryRun: true });
      if (!args.noWire) {
        console.log("  Would check these secrets in Phantom and create applicable webhook stubs:");
        for (const { name } of recipe.providers) {
          const ref = findProviderRef(name);
          if (!ref) console.log(`    ${name}: unknown provider`);
          else for (const secret of ref.secrets) console.log(`    ${name}: ${secret}`);
        }
      }
      outro("Dry run complete — no changes made.");
      return;
    }

    // The marketed golden path is `stack recommend --save && stack apply <id>`,
    // which must work from a blank directory. Auto-init if no .stack.toml so
    // the user isn't forced through a template picker they never asked for.
    if (!hasConfig()) {
      console.log(colors.dim("  ○ no .stack.toml — auto-running `stack init --noInteractive`"));
      try {
        // Loaded with `import()`, as src/index.ts's command table loads it: a
        // module both imported lazily and statically is one Bun 1.2.0 (the
        // oldest supported Bun) bundles into a chunk exporting a name twice.
        const { initCommand } = await import("./init.ts");
        await initCommand.run?.({
          args: {
            noInteractive: true,
            force: false,
            noProvision: true,
            dryRun: false,
            noRollback: false,
            _: [],
          },
          cmd: initCommand,
          rawArgs: ["--noInteractive", "--noProvision"],
          data: undefined,
        } as unknown as Parameters<NonNullable<typeof initCommand.run>>[0]);
      } catch (err) {
        outroErrorFrom(err, "Auto-init failed");
        return;
      }
      if (!hasConfig()) {
        outroError("Auto-init did not produce a .stack.toml. Run `stack init` manually.");
        return;
      }
    }

    // The Phantom preflight guards the provisioning loop and the vault
    // wiring check below — both are no-ops when the recipe names no
    // providers. For that empty wiring plan, skip the probe so a no-op apply
    // never spawns `phantom` (or demands it be installed) for nothing.
    if (recipe.providers.length > 0) {
      await requirePhantom();
    }

    console.log();
    console.log(`  ${colors.bold("recipe")}   ${recipe.id}`);
    console.log(`  ${colors.dim("query")}    ${recipe.query}`);
    console.log(`  ${colors.dim("providers")} ${recipe.providers.map((p) => p.name).join(", ")}`);
    console.log();

    // Re-run addCommand for each provider via the shared provision loop.
    // We intentionally do NOT parallelize: some providers (e.g. Vercel) need
    // cwd state written by earlier steps and interactive prompts don't
    // interleave cleanly.
    const { succeeded, failures } = await provisionProviders(recipe.providers, {
      rollback: !args.noRollback,
    });

    // Phantom-wire only runs when at least one provider made it through — no
    // point checking secrets for services that aren't in the config.
    if (succeeded.length > 0) {
      try {
        const wire = await wirePhantomForRecipe(recipe, { noWire: Boolean(args.noWire) });
        if (!args.noWire) {
          console.log();
          console.log(
            `  ${colors.dim("secrets in vault")} ${wire.present.length} · ${colors.dim("missing")} ${wire.missing.length} · ${colors.dim("webhooks")} ${wire.webhooks.length}${
              wire.skipped.length > 0 ? ` · ${colors.yellow(`skipped ${wire.skipped.length}`)}` : ""
            }`,
          );
          if (wire.missing.length > 0) {
            console.log(
              colors.yellow(
                `  (not in Phantom: ${wire.missing.map((m) => m.split(":")[1]).join(", ")} — store with \`phantom add <NAME>\`)`,
              ),
            );
          }
          if (wire.skipped.length > 0) {
            console.log(colors.dim(`  (phantom-wire skipped: ${wire.skipped.join(", ")})`));
          }
        }
      } catch (err) {
        console.log(colors.yellow(`  ⚠ phantom-wire failed: ${explainUnexpected(err)}`));
      }
    }

    // Verify with doctor — informational; a failing doctor doesn't fail apply.
    try {
      console.log();
      console.log(colors.dim("  › stack doctor"));
      // Loaded with `import()` for the reason given for init above.
      const { doctorCommand } = await import("./doctor.ts");
      await doctorCommand.run?.({
        args: { fix: false, all: false, json: false, _: [] },
        cmd: doctorCommand,
        rawArgs: [],
        data: undefined,
      } as unknown as Parameters<NonNullable<typeof doctorCommand.run>>[0]);
    } catch {
      /* doctor surfaces its own errors */
    }

    if (failures.length > 0) {
      outroError(
        `Some providers failed: ${failures.map((f) => `${f.name}: ${f.message}`).join("; ")}. Fix the cause, then run \`stack apply ${recipe.id}\` again.`,
      );
      return;
    }
    outro(`${colors.green("✓")} ${recipe.id} applied.`);
  },
});

async function pickRecipe(id?: string): Promise<Recipe | null> {
  if (id) {
    try {
      return await readRecipe(id);
    } catch (err) {
      const ids = (await listRecipes()).map((r) => r.id);
      const next =
        ids.length > 0
          ? `Available: ${ids.join(", ")}.`
          : 'Save one first with `stack recommend "<what you are building>" --save`.';
      outroError(`${explainUnexpected(err).replace(/\.$/, "")}. ${next}`);
      return null;
    }
  }

  const all = await listRecipes();
  if (all.length === 0) {
    outroError(
      'No recipes in .stack/recipes, so there is nothing to apply. Save one with `stack recommend "<what you are building>" --save`, then run `stack apply` again.',
    );
    return null;
  }

  if (!process.stdout.isTTY) {
    outroError(
      `No recipe id given, and there is no terminal to pick one in. Available: ${all.map((r) => r.id).join(", ")}. Run \`stack apply ${all[0].id}\`.`,
    );
    return null;
  }

  const picked = await prompts.select({
    message: "Which recipe to apply?",
    options: all.map((r) => ({
      value: r.id,
      label: `${colors.bold(r.id)} ${colors.dim(`· ${r.providers.length} providers`)}`,
      hint: r.query.slice(0, 60),
    })),
  });
  if (prompts.isCancel(picked)) {
    outroError("Cancelled; nothing was applied. Run `stack apply` to pick a recipe again.");
    return null;
  }
  return all.find((r) => r.id === String(picked)) ?? null;
}
