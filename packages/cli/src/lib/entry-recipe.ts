// Lazy-import entry point for `stack recommend --save`'s recipe writer.
// @ashlr/stack-core/ai/recipe is also imported statically by
// commands/apply.ts, so an `import()` of it made it both a split entry point
// and part of a shared chunk; Bun 1.2.0, the oldest supported Bun, bundles
// that into a chunk that exports a name twice, which Node refuses to load.
// Nothing but commands/recommend.ts imports this file, and only with
// `import()`.
import {
  recipeFromRetrieval as recipeFromRetrievalImpl,
  writeRecipe as writeRecipeImpl,
} from "@ashlr/stack-core/ai/recipe";

export const recipeFromRetrieval = recipeFromRetrievalImpl;
export const writeRecipe = writeRecipeImpl;
