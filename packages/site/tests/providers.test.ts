import { describe, expect, test } from "bun:test";
import { PROVIDERS_REF } from "../../core/src/catalog";
import { PROVIDERS } from "../src/lib/providers";

describe("site provider identifiers", () => {
  for (const field of ["name", "slug"] as const) {
    test(`${field} values are nonempty and unique`, () => {
      const seen = new Set<string>();
      const empty: number[] = [];
      const duplicates: string[] = [];

      for (const [index, provider] of PROVIDERS.entries()) {
        const value = provider[field].trim();
        if (!value) empty.push(index);
        if (seen.has(value)) duplicates.push(value);
        seen.add(value);
      }

      expect(empty).toEqual([]);
      expect(duplicates).toEqual([]);
    });
  }

  test("site provider auth chips and mcp flags agree with packages/core/src/catalog.ts", () => {
    const byDisplayName = new Map(PROVIDERS_REF.map((p) => [p.displayName, p]));
    const allowedAuth: Record<string, string[]> = {
      oauth_pkce: ["OAuth"],
      oauth_device: ["Device"],
      pat: ["PAT"],
      api_key: ["API key", "Service key"],
    };

    for (const provider of PROVIDERS) {
      const ref = byDisplayName.get(provider.name);
      expect(ref, `missing catalog entry for ${provider.name}`).toBeDefined();
      expect(
        allowedAuth[ref!.authKind],
        `${provider.name}: auth chip ${provider.auth} vs catalog authKind ${ref!.authKind}`,
      ).toContain(provider.auth);
      const wiresMcp = Boolean(ref!.mcp && !ref!.mcp.preview);
      expect(Boolean(provider.mcp), `${provider.name}: mcp flag vs implemented MCP wiring`).toBe(
        wiresMcp,
      );
    }
  });
});
