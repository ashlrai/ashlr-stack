import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyConfig, readConfig, writeConfig } from "../config.ts";
import { phantomInstallFix } from "../errors.ts";
import { __armPhantomKill, addSecret } from "../phantom.ts";
import { addService } from "../pipeline.ts";
import type { Provider } from "../providers/_base.ts";
import { providers } from "../providers/index.ts";
import { type Harness, setupFakePhantom } from "./_harness.ts";

describe("project metadata before provider contact", () => {
  let h: Harness;
  let cwd: string;
  const contacts = { login: 0, provision: 0, materialize: 0, deprovision: 0 };

  beforeEach(async () => {
    h = setupFakePhantom({}, { initialized: false });
    cwd = mkdtempSync(join(tmpdir(), "stack-preflight-"));
    await writeConfig(emptyConfig(), cwd);
    contacts.login = contacts.provision = contacts.materialize = contacts.deprovision = 0;
    const provider: Provider = {
      name: "preflightfixture",
      displayName: "Inert fixture",
      category: "ai",
      authKind: "api_key",
      async login() {
        contacts.login++;
        return { token: "synthetic" };
      },
      async provision() {
        contacts.provision++;
        return { id: "synthetic", displayName: "fixture" };
      },
      async materialize() {
        contacts.materialize++;
        return { secrets: { NEW_KEY: "synthetic" } };
      },
      async deprovision() {
        contacts.deprovision++;
      },
    };
    providers.preflightfixture = async () => provider;
  });

  afterEach(() => {
    __armPhantomKill();
    Reflect.deleteProperty(providers, "preflightfixture");
    h.cleanup();
    rmSync(cwd, { recursive: true, force: true });
  });

  test("uninitialized config refuses login and provisioning without initializing a vault", async () => {
    const before = readFileSync(join(cwd, ".stack.toml"), "utf8");
    const refusal = await addService({ providerName: "preflightfixture", cwd }).catch(
      (err: Error) => err,
    );
    expect(refusal).toMatchObject({ code: "PHANTOM_PROJECT_NOT_INITIALIZED" });
    // What happened, why, and the one command that fixes it, said once.
    expect((refusal as Error).message).toBe(
      "This project has no Phantom vault yet (`phantom status --json` reports it uninitialized), so there is nowhere to store secrets. Run `phantom init --empty` in your own terminal, then retry.",
    );
    expect(contacts).toEqual({ login: 0, provision: 0, materialize: 0, deprovision: 0 });
    expect(h.callsTo("status")).toEqual([{ cmd: "status", args: ["--json"] }]);
    expect(h.callsTo("init")).toEqual([]);
    expect(h.callsTo("add")).toEqual([]);
    expect(h.callsTo("list")).toEqual([]);
    expect(readFileSync(join(cwd, ".stack.toml"), "utf8")).toBe(before);
  });

  test.each([
    "not-json",
    '{"schema_version":1,"inspection":"metadata-only"}',
    '{"schema_version":2,"inspection":"metadata-only","initialized":true}',
    '{"schema_version":1,"inspection":"metadata-only","initialized":"true"}',
    '{"schema_version":1,"inspection":"vault-health","initialized":true}',
  ])("unknown metadata refuses all provider contact (%s)", async (status) => {
    writeFileSync(
      join(h.dir, "phantom"),
      `#!/bin/sh\ncase "$1" in --version) echo fixture;; *) printf '%s' '${status}';; esac\n`,
    );
    const refusal = await addService({ providerName: "preflightfixture", cwd }).catch(
      (err: Error) => err,
    );
    expect(refusal).toMatchObject({ code: "PHANTOM_METADATA_UNAVAILABLE" });
    expect((refusal as Error).message).toBe(
      `Stack could not tell whether this project's Phantom vault is set up: \`phantom status --json\` failed or answered in a format Stack does not know. ${phantomInstallFix("upgrade")} (Stack needs 0.7.9 or newer), then retry.`,
    );
    expect(contacts).toEqual({ login: 0, provision: 0, materialize: 0, deprovision: 0 });
    expect((await readConfig(cwd)).services.preflightfixture).toBeUndefined();
  });

  test("signal-terminated storage never commits pipeline configuration", async () => {
    writeFileSync(
      join(h.dir, "phantom"),
      [
        "#!/bin/sh",
        'case "$1" in',
        "--version) echo fixture;;",
        'status) echo \'{"schema_version":1,"inspection":"metadata-only","initialized":true}\';;',
        "*) while :; do :; done;;",
        "esac",
        "",
      ].join("\n"),
    );
    __armPhantomKill((child, args) => {
      if (args[0] === "--version" || args[0] === "status") return;
      setImmediate(() => child.kill("SIGTERM"));
    });
    const rolledBack = await addService({ providerName: "preflightfixture", cwd }).catch(
      (err: Error) => err,
    );
    expect(rolledBack).toMatchObject({ code: "ADD_SERVICE_ROLLED_BACK" });
    expect((rolledBack as Error).message).toContain("`stack add preflightfixture` again.");
    expect(contacts).toEqual({ login: 1, provision: 1, materialize: 1, deprovision: 1 });
    expect((await readConfig(cwd)).services.preflightfixture).toBeUndefined();
  });

  // Windows: SIGTERM ends only the Git bash child; its sleep/loop grandchild keeps
  // stdio open, so close never fires and the shard hangs (same as the grandchild test).
  test.skipIf(process.platform === "win32")(
    "cached collision output followed by signal cannot commit pipeline configuration",
    async () => {
      await addSecret("NEW_KEY", "synthetic", cwd);
      writeFileSync(
        join(h.dir, "phantom"),
        [
          "#!/bin/sh",
          'case "$1" in',
          'status) echo \'{"schema_version":1,"inspection":"metadata-only","initialized":true}\';;',
          "*) echo 'already protected' >&2; while :; do :; done;;",
          "esac",
          "",
        ].join("\n"),
      );
      let sawCollision = false;
      __armPhantomKill((child, args) => {
        if (args[0] === "--version" || args[0] === "status") return;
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
      await expect(addService({ providerName: "preflightfixture", cwd })).rejects.toMatchObject({
        code: "ADD_SERVICE_ROLLED_BACK",
      });
      expect(sawCollision).toBe(true);
      expect(contacts).toEqual({ login: 1, provision: 1, materialize: 1, deprovision: 1 });
      expect((await readConfig(cwd)).services.preflightfixture).toBeUndefined();
    },
  );
});
