import type { ArgsDef } from "citty";

/**
 * Canonicalize Stack's long options without rewriting values or passthrough
 * arguments. A declared boolean like noProvision needs its literal name:
 * citty otherwise parses --no-provision as provision=false. Leave actual
 * negations like --no-continue-on-error for citty.
 */
export function normalizeKebabFlags(argv: string[], args: ArgsDef = {}): string[] {
  const out: string[] = [];
  let passthrough = false;
  for (const token of argv) {
    if (passthrough) {
      out.push(token);
      continue;
    }
    if (token === "--") {
      passthrough = true;
      out.push(token);
      continue;
    }
    // Match `--word-word[=value]`: a long flag whose name has an interior
    // hyphen. The name class excludes `=`, so a hyphenated *value* never drags
    // the match past the `=`.
    const match = /^--([a-z0-9]+(?:-[a-z0-9]+)+)(=.*)?$/.exec(token);
    if (match) {
      const camel = match[1].replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
      if (!match[1].startsWith("no-") || args[camel]?.type === "boolean") {
        out.push(`--${camel}${match[2] ?? ""}`);
        continue;
      }
    }
    out.push(token);
  }
  return out;
}
