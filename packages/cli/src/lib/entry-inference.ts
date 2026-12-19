// Lazy-import entry point for `stack recommend --synth`'s inference backend.
// @ashlr/stack-core/ai/inference is also imported statically by core's package
// index, so an `import()` of it made it both a split entry point and part of a
// shared chunk; Bun 1.2.0, the oldest supported Bun, bundles that into a chunk
// that exports a name twice, which Node refuses to load. Nothing but
// commands/recommend.ts imports this file, and only with `import()`.
import {
  NoInferenceBackendError as NoInferenceBackendErrorImpl,
  getInferenceBackend as getInferenceBackendImpl,
} from "@ashlr/stack-core/ai/inference";

export const NoInferenceBackendError = NoInferenceBackendErrorImpl;
export const getInferenceBackend = getInferenceBackendImpl;
