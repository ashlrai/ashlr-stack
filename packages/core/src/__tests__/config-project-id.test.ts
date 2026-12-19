import { describe, expect, test } from "bun:test";
import { emptyConfig, randomProjectId } from "../config.ts";

describe("randomProjectId", () => {
  test("is stk_ plus 12 lowercase hex chars", () => {
    for (let i = 0; i < 50; i++) expect(randomProjectId()).toMatch(/^stk_[0-9a-f]{12}$/);
  });

  test("does not repeat across calls", () => {
    const ids = new Set(Array.from({ length: 200 }, () => randomProjectId()));
    expect(ids.size).toBe(200);
  });

  test("emptyConfig mints a well-formed id", () => {
    expect(emptyConfig().stack.project_id).toMatch(/^stk_[0-9a-f]{12}$/);
  });
});
