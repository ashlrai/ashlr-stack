import { expect, test } from "bun:test";
import { isRecord, parseJsonRecord } from "../fleet/is-record.ts";

test("isRecord accepts only plain objects", () => {
  expect(isRecord({})).toBe(true);
  for (const value of [null, undefined, [], [1], "x", 5, true]) expect(isRecord(value)).toBe(false);
});

test("parseJsonRecord returns plain objects and null for everything else", () => {
  expect(parseJsonRecord('{"a":1}')).toEqual({ a: 1 });
  expect(parseJsonRecord(' {"a":{"b":[1]}}\n')).toEqual({ a: { b: [1] } });
  for (const text of ["", "{", "not json", "null", "[]", '[{"a":1}]', '"x"', "5", "true"])
    expect(parseJsonRecord(text)).toBeNull();
});
