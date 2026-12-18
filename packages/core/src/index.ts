export * from "./config.ts";
export { STACK_MANIFEST, type StackManifest, type StackComponent } from "./stack-manifest.ts";
export {
  isEnabled as isTelemetryEnabled,
  promptFirstRun as promptTelemetryFirstRun,
  emit as emitTelemetry,
  disable as disableTelemetry,
  enable as enableTelemetry,
  type TelemetryEvent,
  type TelemetryConfig,
} from "./telemetry.ts";
export { detectPackageManager, installCommand } from "./pm-detect.ts";
export type { PackageManager } from "./pm-detect.ts";
export * from "./phantom.ts";
export * from "./providers/_base.ts";
export { providers, getProvider, listProviderNames } from "./providers/index.ts";
export { takeRevealRefusals } from "./providers/_helpers.ts";
export * from "./errors.ts";
export * from "./hash.ts";
export * from "./paths.ts";
export * from "./templates.ts";
export * from "./pipeline.ts";
export * from "./detect.ts";
export * from "./detect-source.ts";
export * from "./registry.ts";
export {
  PROVIDER_CATEGORIES,
  PROVIDERS_REF,
  findProviderRef,
  groupByCategory,
} from "./catalog.ts";
export type { AuthKind as CatalogAuthKind, ProviderRef } from "./catalog.ts";
export {
  retrieve,
  retrieveByCategory,
  type RetrievalHit,
  type RetrieveOptions,
} from "./ai/catalog-index.ts";
export {
  PROVIDER_CATEGORY_NAMES,
  buildProvidersReport,
  buildRecommendReport,
  buildTemplatesReport,
  recommendGuidance,
  resolveProviderCategory,
  toRecommendOutputHit,
  unknownCategoryMessage,
  type ProviderRow,
  type ProvidersReport,
  type RecommendOutput,
  type RecommendOutputHit,
  type RecommendReport,
  type TemplatesReport,
} from "./reports.ts";
export {
  listRecipes,
  readRecipe,
  recipeFromRetrieval,
  slugifyQuery,
  writeRecipe,
  type Recipe,
} from "./ai/recipe.ts";
export { wirePhantomForRecipe, type WireResult } from "./ai/phantom-wire.ts";
export {
  ClaudeMCPBackend,
  LocalSLMBackend,
  NoInferenceBackendError,
  getInferenceBackend,
  parseRecipeDraft,
  type InferenceBackend,
  type InferenceMode,
  type InferenceRequest,
  type InferenceResult,
  type InferenceUsage,
  type LocalSLMBackendOptions,
  type LocalSLMEndpoint,
  type GetInferenceBackendOptions,
  type RecipeDraft,
  type RecipeProvider,
} from "./ai/inference.ts";
export { findSwap, suggestSwaps, SWAP_PAIRS } from "./swap.ts";
export type { SwapPair } from "./swap.ts";
export {
  CircuitBreaker,
  type CircuitBreakerOptions,
  type CircuitState,
} from "./ai/circuit-breaker.ts";
export {
  CostTracker,
  defaultCostTracker,
  type CostSummary,
  type RateCard,
  type UsageRecord,
} from "./ai/cost-tracker.ts";
export * from "./agent-onboard.ts";
export * from "./fleet/capability-matrix.ts";
export * from "./fleet/job-run.ts";
export * from "./fleet/is-record.ts";
export * from "./fleet/non-neg-int.ts";
export * from "./fleet/sheet-status.ts";
export * from "./fleet/stage-retry.ts";
