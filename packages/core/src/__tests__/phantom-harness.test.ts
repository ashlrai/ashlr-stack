import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  PhantomTimeoutError,
  __armPhantomKill,
  __resetPhantomCache,
  addSecret,
  assertProjectInitialized,
  completionForClose,
  exec,
  isPhantomInstalled,
  listSecrets,
  probePhantomInstalled,
  removeSecret,
  revealSecret,
} from "../phantom.ts";
import { type Harness, readVault, setupFakePhantom } from "./_harness.ts";

// Tests spawn fake phantom shell/Bun subprocesses; allow headroom under load.
setDefaultTimeout(30_000);

describe("phantom wrapper against the fake harness", () => {
  let h: Harness;

  beforeEach(() => {
    h = setupFakePhantom({ EXISTING_KEY: "preset-value" });
  });

  afterEach(() => {
    __armPhantomKill();
    h.cleanup();
  });

  test("isPhantomInstalled resolves true when the fake binary is on PATH", async () => {
    expect(await isPhantomInstalled()).toBe(true);
  });

  test("the fake phantom stays extensionless so Git bash is the direct child on Windows", () => {
    expect(existsSync(join(h.dir, "phantom"))).toBe(true);
    expect(existsSync(join(h.dir, "phantom.cmd"))).toBe(false);
  });

  test("exec excludes parent credentials and runtime injection variables", async () => {
    const keys = ["STACK_TEST_PARENT_CREDENTIAL", "NODE_OPTIONS", "BASH_ENV", "LD_PRELOAD"];
    const previous = keys.map((key) => process.env[key]);
    try {
      for (const key of keys) process.env[key] = "inert-regression-marker";
      writeFileSync(
        join(h.dir, "phantom"),
        '#!/bin/sh\nfor key in STACK_TEST_PARENT_CREDENTIAL NODE_OPTIONS BASH_ENV LD_PRELOAD; do\n  if printenv "$key" >/dev/null; then exit 9; fi\ndone\ntest -n "$HOME" && test -n "$PATH"\n',
      );
      expect((await exec(["--version"], { allowFailure: true })).code).toBe(0);
    } finally {
      keys.forEach((key, i) => {
        if (previous[i] === undefined) delete process.env[key];
        else process.env[key] = previous[i];
      });
    }
  });

  test("exec forwards Phantom's explicit vault unlock input to the child", async () => {
    const previous = process.env.PHANTOM_VAULT_PASSPHRASE;
    try {
      process.env.PHANTOM_VAULT_PASSPHRASE = "inert-regression-passphrase";
      writeFileSync(
        join(h.dir, "phantom"),
        '#!/bin/sh\ntest "$PHANTOM_VAULT_PASSPHRASE" = "inert-regression-passphrase"\n',
      );
      expect((await exec(["--version"], { allowFailure: true })).code).toBe(0);
    } finally {
      if (previous === undefined) Reflect.deleteProperty(process.env, "PHANTOM_VAULT_PASSPHRASE");
      else process.env.PHANTOM_VAULT_PASSPHRASE = previous;
    }
  });

  test("exec resolves relative PATH entries before entering the project directory", async () => {
    const previousPath = process.env.PATH;
    try {
      writeFileSync(join(h.dir, "phantom"), "#!/bin/sh\nexit 9\n");
      // A relative entry must never be reinterpreted inside the requested cwd.
      process.env.PATH = ".:/usr/bin:/bin";
      await expect(exec(["--version"], { cwd: h.dir })).rejects.toMatchObject({
        code: "PHANTOM_NOT_INSTALLED",
      });
    } finally {
      process.env.PATH = previousPath;
    }
  });

  test("addSecret writes to the fake vault over stdin, never argv", async () => {
    await addSecret("NEW_KEY", "new-value");
    expect((await readVault(h.dir)).NEW_KEY).toBe("new-value");
    expect(h.callsTo("add")).toEqual([{ cmd: "add", args: ["NEW_KEY", "--stdin"] }]);
  });

  test.each(["one\ntwo", "one\rtwo", "one\r\ntwo", "one\n", "one\r"])(
    "addSecret refuses unsupported CR/LF input before spawning (%j)",
    async (value) => {
      await expect(addSecret("NEW_KEY", value)).rejects.toMatchObject({
        code: "PHANTOM_SECRET_VALUE_UNSUPPORTED",
      });
      expect(h.calls()).toEqual([]);
      expect((await readVault(h.dir)).NEW_KEY).toBeUndefined();
    },
  );

  test("the inert producer fixture matches 0.7.9 read_line and CR/LF stripping", async () => {
    await exec(["add", "DIRECT_KEY", "--stdin"], { stdin: "first\r\nsecond" });
    expect((await readVault(h.dir)).DIRECT_KEY).toBe("first");
  });

  test("signal-terminated add fails and never authorizes a later collision", async () => {
    const bin = join(h.dir, "phantom");
    const original = readFileSync(bin, "utf8");
    writeFileSync(
      bin,
      '#!/bin/sh\ncase "$1" in --version) echo fixture;; *) exec sleep 30;; esac\n',
    );
    // The parent kills the child it spawned. A shell `kill -TERM $$` does not
    // surface as SIGTERM when Git bash is the process Node started.
    __armPhantomKill((child, args) => {
      if (args[0] === "--version") return;
      setImmediate(() => child.kill("SIGTERM"));
    });
    await expect(addSecret("NEW_KEY", "same")).rejects.toMatchObject({
      code: "PHANTOM_EXEC_FAILED",
    });
    __armPhantomKill();
    writeFileSync(h.vaultPath, JSON.stringify({ NEW_KEY: "foreign" }));
    writeFileSync(bin, original);
    await expect(addSecret("NEW_KEY", "same")).rejects.toMatchObject({
      code: "PHANTOM_SECRET_EXISTS",
    });
    expect((await readVault(h.dir)).NEW_KEY).toBe("foreign");
  });

  test("signal-terminated remove reports failure; subsequent collision still refuses", async () => {
    await addSecret("NEW_KEY", "same");
    const bin = join(h.dir, "phantom");
    const original = readFileSync(bin, "utf8");
    writeFileSync(bin, "#!/bin/sh\nexec sleep 30\n");
    __armPhantomKill((child) => {
      setImmediate(() => child.kill("SIGTERM"));
    });
    const result = await exec(["remove", "NEW_KEY"], { allowFailure: true });
    expect(result).toMatchObject({ code: 1, signal: "SIGTERM", completion: "signal" });
    expect(await removeSecret("NEW_KEY")).toBe(false);
    __armPhantomKill();
    writeFileSync(bin, original);
    await expect(addSecret("NEW_KEY", "same")).rejects.toMatchObject({
      code: "PHANTOM_SECRET_EXISTS",
    });
    expect((await readVault(h.dir)).NEW_KEY).toBe("same");
  });

  // Windows: SIGTERM ends only the Git bash child; its sleep/loop grandchild keeps
  // stdio open, so close never fires and the shard hangs (same as the grandchild test).
  test.skipIf(process.platform === "win32")(
    "collision wording from a killed repeat never becomes confirmed success",
    async () => {
      await addSecret("NEW_KEY", "same");
      const bin = join(h.dir, "phantom");
      const original = readFileSync(bin, "utf8");
      writeFileSync(bin, "#!/bin/sh\necho 'already protected' >&2\nexec sleep 30\n");
      let sawCollision = false;
      __armPhantomKill((child, args) => {
        if (args[0] === "--version") return;
        let seen = "";
        child.stderr?.on("data", (chunk: Buffer | string) => {
          if (sawCollision) return;
          seen += chunk.toString();
          if (seen.includes("already protected")) {
            sawCollision = true;
            setImmediate(() => child.kill("SIGTERM"));
          }
        });
      });
      await expect(addSecret("NEW_KEY", "same")).rejects.toMatchObject({
        code: "PHANTOM_EXEC_FAILED",
        // StackError appends a remediation hint; match the stable prefix.
        message: expect.stringContaining(
          "Phantom add did not complete; secret storage is unconfirmed.",
        ),
      });
      expect(sawCollision).toBe(true);
      __armPhantomKill();
      writeFileSync(bin, original);
      await expect(addSecret("NEW_KEY", "same")).rejects.toMatchObject({
        code: "PHANTOM_SECRET_EXISTS",
      });
      expect((await readVault(h.dir)).NEW_KEY).toBe("same");
    },
  );

  test("null close fields remain unknown without a signal; signals never attest completion", () => {
    expect(completionForClose(null, null)).toBe("unknown");
    expect(completionForClose(null, "SIGTERM")).toBe("signal");
    expect(completionForClose(0, "SIGTERM")).toBe("signal");
    expect(completionForClose(0, null)).toBe("exited");
    expect(completionForClose(9, null)).toBe("exited");
  });

  test("initialization preflight consumes only metadata status", async () => {
    await assertProjectInitialized(h.dir);
    expect(h.callsTo("status")).toEqual([{ cmd: "status", args: ["--json"] }]);
    expect(h.callsTo("list")).toEqual([]);
    expect(h.callsTo("init")).toEqual([]);
    expect(h.callsTo("reveal")).toEqual([]);
    expect(h.callsTo("add")).toEqual([]);
  });

  test("failed inventory stays unknown instead of appearing empty", async () => {
    writeFileSync(
      join(h.dir, "phantom"),
      '#!/bin/sh\ncase "$1" in --version) echo fixture;; *) exit 9;; esac\n',
    );
    await expect(listSecrets()).rejects.toMatchObject({ code: "PHANTOM_METADATA_UNAVAILABLE" });
  });

  test("addSecret of an existing name fails with PHANTOM_SECRET_EXISTS", async () => {
    await expect(addSecret("EXISTING_KEY", "other")).rejects.toMatchObject({
      code: "PHANTOM_SECRET_EXISTS",
    });
    expect((await readVault(h.dir)).EXISTING_KEY).toBe("preset-value");
  });

  test("addSecret refuses identical and different completed repeats", async () => {
    await addSecret("NEW_KEY", "same");
    await expect(addSecret("NEW_KEY", "same")).rejects.toMatchObject({
      code: "PHANTOM_SECRET_EXISTS",
    });
    await expect(addSecret("NEW_KEY", "different")).rejects.toMatchObject({
      code: "PHANTOM_SECRET_EXISTS",
    });
  });

  test("revealSecret fails closed without a terminal", async () => {
    await expect(revealSecret("EXISTING_KEY")).rejects.toMatchObject({
      code: "PHANTOM_TRUSTED_TERMINAL_REQUIRED",
      // The command names the key that was asked for, not `<KEY>`.
      message: expect.stringContaining("Run `phantom reveal EXISTING_KEY` yourself in a terminal"),
    });
  });

  test("revealSecret failure carries Phantom's own reason, not just the exit code", async () => {
    writeFileSync(
      join(h.dir, "phantom"),
      '#!/bin/sh\ntest "$1" = reveal || exit 0\necho "vault is locked" >&2\nexit 4\n',
    );
    await expect(revealSecret("EXISTING_KEY")).rejects.toMatchObject({
      code: "PHANTOM_EXEC_FAILED",
      message: expect.stringContaining(
        "phantom reveal EXISTING_KEY failed (exit 4): vault is locked",
      ),
    });
  });

  test("listSecrets returns vault keys", async () => {
    await addSecret("ANOTHER", "v");
    const keys = await listSecrets();
    expect(keys).toContain("EXISTING_KEY");
    expect(keys).toContain("ANOTHER");
  });

  test("removeSecret without a terminal reports false and keeps the secret", async () => {
    expect(await removeSecret("EXISTING_KEY")).toBe(false);
    expect(await listSecrets()).toContain("EXISTING_KEY");
  });

  test("exec timeout kills a hung phantom and the install probe reports not installed", async () => {
    writeFileSync(join(h.dir, "phantom"), "#!/bin/sh\nexec sleep 15\n");
    __resetPhantomCache();
    const started = Date.now();
    const result = await exec(["--version"], { allowFailure: true, timeoutMs: 200 });
    expect(result.completion).toBe("signal");
    expect(result.code).not.toBe(0);
    expect(result.timedOut).toBe(true);
    __resetPhantomCache();
    expect(await probePhantomInstalled({ timeoutMs: 200 })).toBe("timeout");
    // A timeout is not cached: once Phantom answers, it is installed.
    writeFileSync(join(h.dir, "phantom"), "#!/bin/sh\necho phantom 0.9.0\n");
    expect(await probePhantomInstalled({ timeoutMs: 5_000 })).toBe("installed");
    writeFileSync(join(h.dir, "phantom"), "#!/bin/sh\nexec sleep 15\n");
    __resetPhantomCache();
    expect(await isPhantomInstalled({ timeoutMs: 200 })).toBe(false);
    __resetPhantomCache();
    await expect(
      listSecrets(undefined, { skipInstallCheck: true, timeoutMs: 200 }),
    ).rejects.toBeInstanceOf(PhantomTimeoutError);
    __resetPhantomCache();
    // Five hung 15s children would take 75s without timeouts; settling far sooner proves the cap.
    expect(Date.now() - started).toBeLessThan(15_000);
  });
  test.skipIf(process.platform === "win32")(
    "timeout kills a grandchild that holds stdio and settles within the cap",
    async () => {
      const pidFile = join(h.dir, "grandchild.pid");
      const pidTmp = `${pidFile}.tmp`;
      writeFileSync(
        join(h.dir, "phantom"),
        `#!/bin/sh\nsleep 30 &\necho $! > '${pidTmp}'\nmv '${pidTmp}' '${pidFile}'\nwait\n`,
      );
      const started = Date.now();
      const result = await exec(["--version"], { allowFailure: true, timeoutMs: 1_500 });
      expect(result.timedOut).toBe(true);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(existsSync(pidFile)).toBe(true);
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      expect(pid).toBeGreaterThan(0);
      const deadline = Date.now() + 5_000;
      let alive = true;
      while (alive && Date.now() < deadline) {
        try {
          process.kill(pid, 0);
          await new Promise((r) => setTimeout(r, 25));
        } catch {
          alive = false;
        }
      }
      expect(alive).toBe(false);
    },
  );
});
