import { describe, expect, test } from "bun:test";
import { sha256Hex } from "../hash.ts";

describe("sha256Hex", () => {
  test("hashes strings and buffers identically", () => {
    const want = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    expect(sha256Hex("abc")).toBe(want);
    expect(sha256Hex(Buffer.from("abc"))).toBe(want);
  });
});
