/**
 * `addService({ repairService })`: re-running setup for a service that is
 * already in `.stack.toml`. `stack doctor --fix` uses it after a fresh clone,
 * where the committed entry has no resource id.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyConfig, readConfig, writeConfig } from "../config.ts";
import { StackError } from "../errors.ts";
import { addService } from "../pipeline.ts";
import type { Provider } from "../providers/_base.ts";
import { providers } from "../providers/index.ts";
import { type Harness, readVault, setupFakePhantom } from "./_harness.ts";

const stub = (over: Partial<Provider> = {}): Provider => ({
  name: "stubsvc",
  displayName: "Stub Service",
  category: "database",
  authKind: "api_key",
  async login() {
    return { token: "stub-token", identity: { id: "user-1" } };
  },
  async provision(_ctx, _auth, opts) {
    const id = opts.existingResourceId ?? "fresh-resource";
    return { id, displayName: id };
  },
  async materialize() {
    return { secrets: { STUB_API_KEY: "secret-value" } };
  },
  ...over,
});

describe("addService repairing an existing service", () => {
  let h: Harness;
  let cwd: string;

  /** The committed shape a teammate clones: named services, no instance data. */
  async function cloned(serviceName: string): Promise<void> {
    const config = emptyConfig();
    config.services[serviceName] = {
      provider: "stubsvc",
      secrets: ["STUB_API_KEY"],
      created_at: "",
    };
    config.services.other = { provider: "openai", secrets: ["OPENAI_API_KEY"], created_at: "" };
    await writeConfig(config, cwd);
  }

  beforeEach(() => {
    h = setupFakePhantom();
    cwd = mkdtempSync(join(tmpdir(), "stack-repair-"));
    providers.stubsvc = async () => stub();
  });

  afterEach(() => {
    Reflect.deleteProperty(providers, "stubsvc");
    h.cleanup();
    rmSync(cwd, { recursive: true, force: true });
  });

  test("a plain add still refuses a service that is already in the stack", async () => {
    await cloned("stubsvc");

    const err = await addService({ providerName: "stubsvc", cwd, interactive: false }).catch(
      (e: unknown) => e,
    );

    expect(err).toMatchObject({ code: "SERVICE_ALREADY_ADDED" });
    expect(await readVault(h.dir)).toEqual({});
    expect((await readConfig(cwd)).services.stubsvc.resource_id).toBeUndefined();
  });

  test("a repair sets up an entry that has no resource id yet", async () => {
    await cloned("stubsvc");

    const result = await addService({
      providerName: "stubsvc",
      repairService: "stubsvc",
      cwd,
      interactive: false,
    });

    expect(result.resourceId).toBe("fresh-resource");
    expect(await readVault(h.dir)).toEqual({ STUB_API_KEY: "secret-value" });
    const { services } = await readConfig(cwd);
    expect(services.stubsvc).toMatchObject({
      provider: "stubsvc",
      resource_id: "fresh-resource",
      secrets: ["STUB_API_KEY"],
    });
  });

  test("a repair writes back under the service's own name, not the provider's", async () => {
    await cloned("db");

    await addService({ providerName: "stubsvc", repairService: "db", cwd, interactive: false });

    const { services } = await readConfig(cwd);
    expect(Object.keys(services).sort()).toEqual(["db", "other"]);
    expect(services.db).toMatchObject({ provider: "stubsvc", resource_id: "fresh-resource" });
    // The neighbouring service is carried over untouched.
    expect(services.other).toMatchObject({ provider: "openai", secrets: ["OPENAI_API_KEY"] });
  });

  test("a repair keeps the resource the entry already points at", async () => {
    await cloned("db");

    const result = await addService({
      providerName: "stubsvc",
      repairService: "db",
      existingResourceId: "kept-resource",
      cwd,
      interactive: false,
    });

    expect(result.resourceId).toBe("kept-resource");
    expect((await readConfig(cwd)).services.db.resource_id).toBe("kept-resource");
  });

  test("with no terminal, a repair names `stack doctor --fix`, the command that can finish it", async () => {
    await cloned("db");
    providers.stubsvc = async () =>
      stub({
        async login() {
          throw new StackError("STUBSVC_AUTH_REQUIRED", "Stub Service: no valid key in vault.");
        },
      });

    const err = await addService({
      providerName: "stubsvc",
      repairService: "db",
      cwd,
      interactive: false,
    }).catch((e: unknown) => e);

    expect(err).toMatchObject({ code: "STUBSVC_AUTH_REQUIRED" });
    const message = (err as Error).message;
    expect(message).toContain("Ask the user to run `stack doctor --fix` in their own terminal");
    expect(message).toContain("the service was left as it was");
    // `stack add` would refuse: the service is already in the stack.
    expect(message).not.toContain("stack add");
    expect((await readConfig(cwd)).services.db.resource_id).toBeUndefined();
  });

  test("a repair that fails part-way says to run `stack doctor --fix` again and leaves the entry alone", async () => {
    await cloned("db");
    providers.stubsvc = async () =>
      stub({
        async materialize() {
          throw new Error("upstream refused");
        },
      });

    const err = await addService({
      providerName: "stubsvc",
      repairService: "db",
      cwd,
      interactive: false,
    }).catch((e: unknown) => e);

    expect(err).toMatchObject({ code: "ADD_SERVICE_PARTIAL_FAILURE" });
    const message = (err as Error).message;
    expect(message).toContain('failed at step "materialize"');
    expect(message).toContain("run `stack doctor --fix` again");
    expect(message).not.toContain("`stack add stubsvc`");
    const { services } = await readConfig(cwd);
    expect(Object.keys(services).sort()).toEqual(["db", "other"]);
    expect(services.db.resource_id).toBeUndefined();
  });
});
