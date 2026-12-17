import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf-8")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

// dist/server.js is a self-contained bundle (see src/build.ts). Anything it
// inlines belongs in devDependencies: listing it under dependencies makes
// `npx ashlr-stack-mcp` install ~100 packages the bundle never loads.
describe("ashlr-stack-mcp dependencies", () => {
  test("the MCP SDK is bundled, so it is a devDependency", () => {
    expect(pkg.dependencies?.["@modelcontextprotocol/sdk"]).toBeUndefined();
    expect(pkg.devDependencies?.["@modelcontextprotocol/sdk"]).toBeDefined();
  });

  test("the stack CLI stays a runtime dependency (resolved at runtime, never inlined)", () => {
    expect(pkg.dependencies?.["@ashlr/stack"]).toBeDefined();
  });
});
