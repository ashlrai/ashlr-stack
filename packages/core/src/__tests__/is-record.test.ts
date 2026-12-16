import { expect, test } from "bun:test";
import { isRecord } from "../fleet/is-record.ts";

test("isRecord accepts only plain objects", () => {
  expect(isRecord({})).toBe(true);
  for (const value of [null, undefined, [], [1], "x", 5, true]) expect(isRecord(value)).toBe(false);
});
