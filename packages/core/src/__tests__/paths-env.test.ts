import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { OAUTH_DEFAULTS, resolveOAuthClientId } from "../env.ts";
import { isAbsolutePathLike, stackConfigDir } from "../paths.ts";

describe("stackConfigDir", () => {
  test("is ~/.ashlr/stack under the current home", () => {
    expect(stackConfigDir()).toBe(join(homedir(), ".ashlr", "stack"));
  });
});

describe("isAbsolutePathLike", () => {
  test("recognises POSIX absolute paths only on non-Windows platforms", () => {
    for (const platform of ["linux", "darwin"] as const) {
      expect(isAbsolutePathLike("/usr/local", platform)).toBe(true);
      expect(isAbsolutePathLike("usr/local", platform)).toBe(false);
      expect(isAbsolutePathLike("./x", platform)).toBe(false);
      expect(isAbsolutePathLike("", platform)).toBe(false);
      // A Windows drive path is relative as far as POSIX is concerned.
      expect(isAbsolutePathLike("C:\\Users", platform)).toBe(false);
    }
  });

  test("recognises drive and UNC paths on win32, whichever OS runs this", () => {
    expect(isAbsolutePathLike("C:\\Users\\me", "win32")).toBe(true);
    expect(isAbsolutePathLike("d:/work", "win32")).toBe(true);
    expect(isAbsolutePathLike("\\\\server\\share", "win32")).toBe(true);
    expect(isAbsolutePathLike("\\rooted", "win32")).toBe(false);
    expect(isAbsolutePathLike("C:rel", "win32")).toBe(false);
    expect(isAbsolutePathLike("/usr/local", "win32")).toBe(false);
    expect(isAbsolutePathLike("work\\x", "win32")).toBe(false);
  });
});

describe("resolveOAuthClientId", () => {
  test("a runtime override wins", () => {
    expect(resolveOAuthClientId("github", "abc123")).toBe("abc123");
  });

  test("with no override it falls back to the shipped default", () => {
    const shipped = OAUTH_DEFAULTS.supabase;
    expect(resolveOAuthClientId("supabase")).toBe(shipped.length > 0 ? shipped : undefined);
  });

  test("an empty value means no client ID, so callers fall back to token paste", () => {
    expect(resolveOAuthClientId("github", "")).toBeUndefined();
  });
});
