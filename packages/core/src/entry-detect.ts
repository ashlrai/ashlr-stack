// Lazy-import entry point for dotenv provider detection. detect.ts is also
// imported statically by the CLI's import command, so an `import()` of it made
// it both a split entry point and part of a shared chunk; Bun 1.2.0, the
// oldest supported Bun, bundles that into a chunk that exports a name twice,
// which Node refuses to load. Nothing but detect-source.ts imports this file,
// and only with `import()`.
import { detectProvider as detectProviderImpl, parseEnv as parseEnvImpl } from "./detect.ts";

export const parseEnv = parseEnvImpl;
export const detectProvider = detectProviderImpl;
