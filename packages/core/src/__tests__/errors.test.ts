import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigInvalidError,
  ConfigNotFoundError,
  PhantomNotInstalledError,
  ProviderNotFoundError,
  SourceDirectoryNotFoundError,
  StackError,
  closestName,
  explainUnexpected,
  isEnoent,
  phantomInstallFix,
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
  test("a provider named by a .stack.toml service points at that entry", () => {
    const err = new ProviderNotFoundError("vercl", ["vercel", "neon"], "web");
    expect(err.code).toBe("PROVIDER_NOT_FOUND");
    expect(err.message).toBe(
      'Service "web" in .stack.toml uses provider "vercl", which Stack does not know. Did you mean vercel? Set `provider` under [services.web] to a name from `stack providers`, or drop the entry with `stack remove web`.',
    );
    // Nothing close: no guess, same two fixes.
    expect(new ProviderNotFoundError("zzz", ["vercel"], "web").message).toBe(
      'Service "web" in .stack.toml uses provider "zzz", which Stack does not know. Set `provider` under [services.web] to a name from `stack providers`, or drop the entry with `stack remove web`.',
    );
  });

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

  test("`command` turns the suggestion into the exact command to run", () => {
    const err = new ProviderNotFoundError(
      "vercle",
      ["vercel", "supabase"],
      undefined,
      "stack login",
    );
    expect(err.message).toBe(
      'No provider registered for "vercle". Did you mean `stack login vercel`? Run `stack providers` to list them.',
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
    expect(err.message).toContain("no `phantom` on PATH");
    expect(err.message).toContain(`${phantomInstallFix()}, then retry.`);
  });
});

describe("ConfigNotFoundError", () => {
  test("uses the CONFIG_NOT_FOUND code and points at the missing path and stack init", () => {
    const err = new ConfigNotFoundError("/work/app/.stack.toml");
    expect(err).toBeInstanceOf(StackError);
    expect(err.code).toBe("CONFIG_NOT_FOUND");
    expect(err.message).toBe("No .stack.toml at /work/app/.stack.toml. Run `stack init` first.");
  });

  test("run from a project subdirectory: names the root to cd to instead of `stack init`", () => {
    const root = mkdtempSync(join(tmpdir(), "stack-cfg-root-"));
    const sub = join(root, "src", "lib");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(root, ".stack.toml"), '[stack]\nversion = "1"\n');
    try {
      const err = new ConfigNotFoundError(join(sub, ".stack.toml"));
      expect(err.code).toBe("CONFIG_NOT_FOUND");
      expect(err.message).toBe(
        `No .stack.toml at ${join(sub, ".stack.toml")}. Stack reads it from the current directory only: run \`cd ${root}\` (the project root), then retry, or \`stack init\` to start a separate project here.`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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

describe("PhantomTimeoutError", () => {
  test("names the verb, the budget and the fix, as a StackError", async () => {
    const { PhantomTimeoutError } = await import("../phantom.ts");
    const err = new PhantomTimeoutError(["list"], 2000);
    expect(err).toBeInstanceOf(StackError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("PhantomTimeoutError");
    expect(err.code).toBe("PHANTOM_TIMEOUT");
    expect(err.message).toContain("phantom list timed out after 2000ms");
    expect(err.message).toContain("`phantom list`");
    expect(err.message).toContain(`${phantomInstallFix("upgrade")}, then retry.`);
    // A StackError's message already carries the fix, so it passes through.
    expect(explainUnexpected(err)).toBe(err.message);
  });

  test("an unknown budget says 'timed out' without a literal '?ms'", async () => {
    const { PhantomTimeoutError } = await import("../phantom.ts");
    const err = new PhantomTimeoutError(["status"], undefined);
    expect(err.message).toContain("phantom status timed out");
    expect(err.message).not.toContain("?ms");
    expect(err.message).toContain("`phantom status`");
  });
});

describe("closestName", () => {
  test("matches within two edits, case-insensitively", () => {
    expect(closestName("Supabse", ["neon", "supabase"])).toBe("supabase");
    expect(closestName("nosuch", ["neon", "supabase"])).toBeUndefined();
    expect(closestName("x", [])).toBeUndefined();
  });

  test("an unambiguous prefix of 3+ letters names the candidate", () => {
    expect(closestName("ver", ["vercel", "neon"])).toBe("vercel");
    expect(closestName("supa", ["supabase", "neon"])).toBe("supabase");
    expect(closestName("su", ["supabase"])).toBeUndefined();
    // Ambiguous prefixes suggest nothing rather than guess.
    expect(closestName("sup", ["supabase", "superlink"])).toBeUndefined();
  });

  test("a swapped pair of letters is one edit, so the intended name wins", () => {
    // Plain Levenshtein scores both at 2 and returned whichever sorted first.
    expect(closestName("stack_lsit", ["stack_init", "stack_list"])).toBe("stack_list");
    expect(closestName("supbaase", ["supabase"], 1)).toBe("supabase");
    expect(closestName("neno", ["neon"], 1)).toBe("neon");
    expect(closestName("supbaase", ["supabase"], 0)).toBeUndefined();
  });

  test("short names get a tighter limit, so unrelated commands are not suggested", () => {
    expect(closestName("mcp", ["ci", "init"])).toBeUndefined();
    expect(closestName("token", ["open", "list"])).toBeUndefined();
    expect(closestName("ls", ["list", "ci"])).toBeUndefined();
    expect(closestName("cii", ["ci"])).toBe("ci");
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

describe("explainUnexpected", () => {
  const errno = (code: string, extra: Record<string, unknown> = {}) =>
    Object.assign(new Error(`${code}: raw node text`), { code, ...extra });

  test("a raw fs error names the file, the reason and the fix, without the node text", () => {
    const msg = explainUnexpected(errno("EACCES", { path: "/p/.stack.toml", syscall: "open" }));
    expect(msg).toContain("Cannot access /p/.stack.toml: permission denied.");
    expect(msg).toContain("chmod u+rw /p/.stack.toml");
    expect(msg).not.toContain("raw node text");
  });

  test("a read syscall gets the read fix", () => {
    const msg = explainUnexpected(errno("ENOENT", { path: "/p/x", syscall: "stat" }));
    expect(msg).toContain("Cannot read /p/x: it does not exist.");
  });

  test("network failures, including a fetch cause, say what to check", () => {
    for (const err of [
      errno("ENOTFOUND"),
      errno("ECONNREFUSED"),
      errno("ENETDOWN"),
      errno("EAI_FAIL"),
      errno("EPROTO"),
      Object.assign(new Error("fetch failed"), { cause: { code: "ETIMEDOUT" } }),
      new Error("Unable to connect. Is the computer able to access the url?"),
    ])
      expect(explainUnexpected(err)).toMatch(/network request failed.*internet connection/);
  });

  test("a certificate-verification failure names the interceptor and the fix", () => {
    const msg = explainUnexpected(errno("SELF_SIGNED_CERT_IN_CHAIN"));
    expect(msg).toContain("certificate verification (SELF_SIGNED_CERT_IN_CHAIN)");
    expect(msg).toContain("proxy, VPN or antivirus");
    expect(msg).toContain("NODE_EXTRA_CA_CERTS");
  });

  test("undici timeout codes on the fetch cause get the timed-out answer", () => {
    const msg = explainUnexpected(
      Object.assign(new TypeError("fetch failed"), {
        cause: { code: "UND_ERR_CONNECT_TIMEOUT" },
      }),
    );
    expect(msg).toContain("timed out waiting for the server (UND_ERR_CONNECT_TIMEOUT)");
  });

  test("undici socket teardown gets the lost-connection answer", () => {
    expect(explainUnexpected(errno("UND_ERR_SOCKET"))).toContain(
      "connection was lost mid-request (UND_ERR_SOCKET)",
    );
  });

  test("a missing module says the install is incomplete and how to reinstall", () => {
    const msg = explainUnexpected(errno("ERR_MODULE_NOT_FOUND"));
    expect(msg).toContain("installation is incomplete");
    expect(msg).toContain("`npm install --global @ashlr/stack@latest`");
  });

  test("an AggregateError, or a fetch cause that is one, explains the first inner error", () => {
    const aggregate = new AggregateError(
      [errno("ECONNREFUSED"), errno("EHOSTDOWN")],
      "All promises were rejected",
    );
    expect(explainUnexpected(aggregate)).toContain("network request failed (ECONNREFUSED)");
    const wrapped = Object.assign(new TypeError("fetch failed"), { cause: aggregate });
    expect(explainUnexpected(wrapped)).toContain("network request failed (ECONNREFUSED)");
  });

  test("a port clash says how to free it", () => {
    expect(explainUnexpected(errno("EADDRINUSE"))).toContain("--port");
  });

  test("a missing spawned binary says to install it, not that a file is unreadable", () => {
    // child_process reports `{code:"ENOENT", syscall:"spawn <cmd>", path:"<cmd>"}`;
    // the fs branch used to call that "Cannot read <cmd>".
    const msg = explainUnexpected(errno("ENOENT", { syscall: "spawn phantom", path: "phantom" }));
    expect(msg).toContain("Could not run `phantom`");
    expect(msg).toContain("not installed or not on PATH");
    expect(msg).not.toContain("Cannot read");
  });

  test("a non-ENOENT spawn failure names the program and the check", () => {
    const msg = explainUnexpected(errno("EACCES", { syscall: "spawn phm", path: "phm" }));
    expect(msg).toContain("Could not run `phm` (EACCES: permission denied)");
    expect(msg).toContain("installed and executable");
  });

  test("aborted and timed-out requests get a retry line, not the DOMException text", () => {
    for (const name of ["AbortError", "TimeoutError"]) {
      const err = Object.assign(new Error("The operation timed out"), { name });
      expect(explainUnexpected(err)).toBe(
        "A request timed out or was aborted. Check the connection, then retry.",
      );
    }
  });

  test("a language-level error keeps its message and gets the bug hint", () => {
    for (const err of [
      new TypeError("undefined is not a function"),
      new RangeError("Maximum call stack size exceeded"),
      new ReferenceError("x is not defined"),
      new SyntaxError("Unexpected token }"),
    ]) {
      const msg = explainUnexpected(err);
      expect(msg).toContain(err.message);
      expect(msg).toContain("Stack bug");
      expect(msg).toContain("--debug");
    }
  });

  test("a TypeError that is really a network failure keeps the network answer", () => {
    const withCause = Object.assign(new TypeError("fetch failed"), {
      cause: { code: "ECONNREFUSED" },
    });
    for (const err of [withCause, new TypeError("fetch failed")]) {
      expect(explainUnexpected(err)).toMatch(/network request failed.*internet connection/);
      expect(explainUnexpected(err)).not.toContain("bug");
    }
  });

  test("EMFILE, ENOTEMPTY and EBUSY get plain-English reasons and fixes", () => {
    const emfile = explainUnexpected(errno("EMFILE", { path: "/p/f", syscall: "open" }));
    expect(emfile).toContain("Cannot access /p/f: too many files are open.");
    expect(emfile).toContain("ulimit -n");
    const notempty = explainUnexpected(errno("ENOTEMPTY", { path: "/p/d", syscall: "rmdir" }));
    expect(notempty).toContain("the directory is not empty");
    expect(notempty).toContain("Empty the directory or rename it, then retry.");
    const busy = explainUnexpected(errno("EBUSY", { path: "/p/f", syscall: "unlink" }));
    expect(busy).toContain("in use by another program");
    expect(busy).toContain("Close the program using it, then retry.");
  });

  test("bad JSON says it is a file problem and the fix", () => {
    const msg = explainUnexpected(new SyntaxError("JSON Parse error: Unexpected EOF"));
    expect(msg).toContain("not valid JSON");
    expect(msg).toContain("--debug");
  });

  test("Stack's own errors, plain messages and non-errors pass through", () => {
    const own = new StackError("X", "already actionable.");
    expect(explainUnexpected(own)).toBe(own.message);
    expect(explainUnexpected(new Error("Invalid timestamp"))).toBe("Invalid timestamp");
    expect(explainUnexpected("boom")).toBe("boom");
  });
});
