import { prependPath, writeShimmedExecutable } from "../../../core/src/__tests__/_harness.ts";

export { prependPath };

/** Install the existing shell fixture through the shared executable helper. */
export function writePhantomShim(dir: string, script: string): string {
  return writeShimmedExecutable(dir, "phantom", script);
}
