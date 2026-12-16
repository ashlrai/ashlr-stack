import { describe, expect, test } from "bun:test";
import {
  ConfigInvalidError,
  ConfigNotFoundError,
  PhantomNotInstalledError,
  ProviderNotFoundError,
  SourceDirectoryNotFoundError,
  StackError,
  closestName,
  isEnoent,
} from "../errors.ts";

describe("StackError", () => {
  test("carries a machine-readable code alongside the message", () => {
    const err = new StackError("SOME_CODE", "something broke");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(StackError);
    expect(err.name).toBe("StackError");
    expect(err.code).toBe("SOME_CODE");
    expect(err.message).toBe("something broke");
  });

  test("edge: omitting options leaves no cause on the error", () => {
    const err = new StackError("SOME_CODE", "no cause given");
    expect("cause" in err).toBe(false);
    expect(err.cause).toBeUndefined();
  });

  test("forwards an explicit cause from options", () => {
    const root = new Error("disk full");
    const err = new StackError("SOME_CODE", "wrapped", { cause: root });
    expect(err.cause).toBe(root);
  });
});

describe("ProviderNotFoundError", () => {
  test("uses the PROVIDER_NOT_FOUND code and names the provider", () => {
    const err = new ProviderNotFoundError("acme");
    expect(err).toBeInstanceOf(StackError);
    expect(err.code).toBe("PROVIDER_NOT_FOUND");
    expect(err.message).toBe(
      'No provider registered for "acme". Run `stack providers` to list them.',
    );
  });

  test("suggests the registered name a typo meant", () => {
    const err = new ProviderNotFoundError("opneai", ["anthropic", "openai", "supabase"]);
    expect(err.message).toBe(
      'No provider registered for "opneai". Did you mean openai? Run `stack providers` to list them.',
    );
  });

  test("getProvider passes the registry, so `stack login supabse` gets a suggestion", async () => {
    const { getProvider } = await import("../providers/index.ts");
    await expect(getProvider("supabse")).rejects.toThrow("Did you mean supabase?");
  });

  test("getProvider rejects Object.prototype names instead of returning a non-provider", async () => {
    // Regression: `stack login constructor` used to crash with
    // "provider.login is not a function" because the registry lookup
    // fell through to Object.prototype.
    const { getProvider } = await import("../providers/index.ts");
    for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
      const err = await getProvider(name).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ProviderNotFoundError);
      expect((err as ProviderNotFoundError).code).toBe("PROVIDER_NOT_FOUND");
    }
  });

  test("edge: an empty provider name still produces a well-formed message", () => {
    const err = new ProviderNotFoundError("");
    expect(err.code).toBe("PROVIDER_NOT_FOUND");
    expect(err.message).toBe('No provider registered for "". Run `stack providers` to list them.');
  });
});

describe("PhantomNotInstalledError", () => {
  test("uses the PHANTOM_NOT_INSTALLED code and includes the install command", () => {
    const err = new PhantomNotInstalledError();
    expect(err).toBeInstanceOf(StackError);
    expect(err.code).toBe("PHANTOM_NOT_INSTALLED");
    expect(err.message).toContain("not found on PATH");
    expect(err.message).toContain("brew install ashlrai/phantom/phantom");
  });
});

describe("ConfigNotFoundError", () => {
  test("uses the CONFIG_NOT_FOUND code and points at the missing path and stack init", () => {
    const err = new ConfigNotFoundError("/work/app/.stack.toml");
    expect(err).toBeInstanceOf(StackError);
    expect(err.code).toBe("CONFIG_NOT_FOUND");
    expect(err.message).toBe("No .stack.toml at /work/app/.stack.toml. Run `stack init` first.");
  });
});

describe("SourceDirectoryNotFoundError", () => {
  test("error path: keeps the underlying failure as cause so callers can inspect it", () => {
    const fsError = new Error("ENOENT: no such file or directory");
    const err = new SourceDirectoryNotFoundError("/missing/src", { cause: fsError });
    expect(err).toBeInstanceOf(StackError);
    expect(err.code).toBe("SOURCE_DIRECTORY_NOT_FOUND");
    expect(err.message).toBe(
      "Source directory not found: /missing/src. Check the path, or run from your project root.",
    );
    expect(err.cause).toBe(fsError);
  });

  test("is catchable by code when thrown", () => {
    const thrower = () => {
      throw new SourceDirectoryNotFoundError("/missing/src");
    };
    let caught: unknown;
    try {
      thrower();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(StackError);
    expect((caught as StackError).code).toBe("SOURCE_DIRECTORY_NOT_FOUND");
    expect((caught as Error).cause).toBeUndefined();
  });
});

describe("closestName", () => {
  test("matches within two edits, case-insensitively", () => {
    expect(closestName("Supabse", ["neon", "supabase"])).toBe("supabase");
    expect(closestName("nosuch", ["neon", "supabase"])).toBeUndefined();
    expect(closestName("x", [])).toBeUndefined();
  });
});

describe("StackError hint option", () => {
  test("hint: false keeps the code's generic hint off a specific message", () => {
    const withHint = new StackError("OPENAI_AUTH_REQUIRED", "no key.");
    expect(withHint.message).toContain("`stack login openai`");
    const without = new StackError("OPENAI_AUTH_REQUIRED", "Run `stack add openai`.", {
      hint: false,
    });
    expect(without.message).toBe("Run `stack add openai`.");
    expect("cause" in without).toBe(false);
  });
});

describe("ConfigInvalidError", () => {
  test("names the file, the line and the reason, without smol-toml's code frame", () => {
    const cause = Object.assign(
      new Error(
        "Invalid TOML document: incomplete key-value: cannot find end of key\n\n1:  this is [not toml\n    ^\n",
      ),
      { line: 1, column: 1 },
    );
    const err = new ConfigInvalidError("/p/.stack.toml", cause);
    expect(err.code).toBe("CONFIG_INVALID");
    expect(err.cause).toBe(cause);
    expect(err.message).toBe(
      "/p/.stack.toml is not valid TOML at line 1: incomplete key-value: cannot find end of key. Fix the syntax at that line (it is plain TOML), then retry.",
    );
    expect(err.message).not.toContain("^");
  });
});

describe("isEnoent", () => {
  test("matches only objects whose code is ENOENT", () => {
    expect(isEnoent(Object.assign(new Error("x"), { code: "ENOENT" }))).toBe(true);
    expect(isEnoent({ code: "ENOENT" })).toBe(true);
    expect(isEnoent(Object.assign(new Error("x"), { code: "EACCES" }))).toBe(false);
    expect(isEnoent(new Error("ENOENT"))).toBe(false);
    expect(isEnoent(null)).toBe(false);
    expect(isEnoent("ENOENT")).toBe(false);
  });
});
