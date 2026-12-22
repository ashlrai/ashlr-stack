import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Harness, setupFakePhantom } from "../../../core/src/__tests__/_harness.ts";
import { readConfig } from "../../../core/src/config.ts";
import { tmpDirs } from "./_cli.ts";
import { type ProviderStubs, STUB_SECRET_VALUE, runWithStubs } from "./_stub-providers.ts";

/**
 * `stack swap` run to completion without a terminal: what ends up in
 * `.stack.toml` and the vault, and what the user is told. The fake `phantom`
 * behaves like Phantom Secrets 0.7.9, which neither removes nor reveals a
 * secret headlessly.
 */

const newTmp = tmpDirs();

let h: Harness;
let dir: string;

beforeEach(() => {
  h = setupFakePhantom({ RESEND_API_KEY: "old-key-not-real" });
  dir = newTmp("stack-swap-run-");
});

afterEach(() => h.cleanup());

function project(services: string): void {
  writeFileSync(
    join(dir, ".stack.toml"),
    `[stack]\nversion = "1"\n\n${services}\n[[environments]]\nname = "dev"\ndefault = true\n`,
  );
}

const RESEND = '[services.resend]\nprovider = "resend"\nsecrets = ["RESEND_API_KEY"]\n';
const SENDGRID: ProviderStubs = { sendgrid: { secrets: ["SENDGRID_API_KEY"] } };

const services = async () => (await readConfig(dir)).services;
const vault = (): Record<string, string> => JSON.parse(readFileSync(h.vaultPath, "utf8"));

describe("stack swap (no terminal)", () => {
  test("adds the new provider, drops the old service and names the secret Phantom kept", async () => {
    project(RESEND);
    const { code, out } = runWithStubs(SENDGRID, ["swap", "resend", "sendgrid"], dir);

    expect(code).toBe(0);
    expect(out).toContain("Swapped resend → sendgrid");
    expect(out).not.toContain(STUB_SECRET_VALUE);

    const after = await services();
    expect(Object.keys(after)).toEqual(["sendgrid"]);
    expect(after.sendgrid).toMatchObject({
      provider: "sendgrid",
      resource_id: "sendgrid-res-1",
      secrets: ["SENDGRID_API_KEY"],
    });
    expect(vault().SENDGRID_API_KEY).toBe(STUB_SECRET_VALUE);

    // Phantom removes nothing headlessly, so the old key is still stored and
    // the user is given the command that removes it.
    expect(vault().RESEND_API_KEY).toBe("old-key-not-real");
    expect(out).toContain("Phantom kept 1 secret(s)");
    expect(out).toContain("phantom remove RESEND_API_KEY");
  });

  test("--keepFrom leaves the old service configured and asks Phantom to remove nothing", async () => {
    project(RESEND);
    const { code, out } = runWithStubs(SENDGRID, ["swap", "resend", "sendgrid", "--keepFrom"], dir);

    expect(code).toBe(0);
    expect(Object.keys(await services()).sort()).toEqual(["resend", "sendgrid"]);
    expect(h.callsTo("remove")).toEqual([]);
    expect(out).not.toContain("Phantom kept");
  });

  test("a service named differently from its provider is swapped by provider name", async () => {
    project('[services.mail]\nprovider = "resend"\nsecrets = ["RESEND_API_KEY"]\n');

    const plan = runWithStubs(SENDGRID, ["swap", "resend", "sendgrid", "--dryRun"], dir);
    expect(plan.code).toBe(0);
    expect(plan.out).toContain("Remove  resend (service mail)  (1 secret(s))");
    expect(Object.keys(await services())).toEqual(["mail"]);

    const { code, out } = runWithStubs(SENDGRID, ["swap", "resend", "sendgrid"], dir);
    expect(code).toBe(0);
    expect(out).toContain("Swapped resend → sendgrid");
    expect(Object.keys(await services())).toEqual(["sendgrid"]);
  });

  test("a destination that is already in the stack fails and changes nothing", async () => {
    project(`${RESEND}\n[services.sendgrid]\nprovider = "sendgrid"\nsecrets = []\n`);
    const { code, out } = runWithStubs(SENDGRID, ["swap", "resend", "sendgrid"], dir);

    expect(code).toBe(1);
    expect(out).toContain("Failed to provision sendgrid:");
    expect(out).toContain("already in this stack");
    expect(out).toContain("resend is unchanged");
    expect(Object.keys(await services()).sort()).toEqual(["resend", "sendgrid"]);
    expect(vault()).toEqual({ RESEND_API_KEY: "old-key-not-real" });
  });

  test("a destination that cannot log in leaves the old service and the vault alone", async () => {
    project(RESEND);
    const { code, out } = runWithStubs(
      { sendgrid: { fail: true } },
      ["swap", "resend", "sendgrid"],
      dir,
    );

    expect(code).toBe(1);
    expect(out).toContain("resend is unchanged");
    expect(out).not.toContain("Swapped");
    expect(Object.keys(await services())).toEqual(["resend"]);
    expect(vault()).toEqual({ RESEND_API_KEY: "old-key-not-real" });
    expect(h.callsTo("remove")).toEqual([]);
  });

  test("an env-key alias Stack cannot write is named with the command that adds it", async () => {
    project('[services.supabase]\nprovider = "supabase"\nsecrets = ["SUPABASE_URL"]\n');
    const { code, out } = runWithStubs(
      { neon: { secrets: ["DATABASE_URL"] } },
      ["swap", "supabase", "neon"],
      dir,
    );

    expect(code).toBe(0);
    expect(out).toContain("alias SUPABASE_URL was not written");
    expect(out).toContain("`phantom add SUPABASE_URL` and paste the DATABASE_URL value");
    expect(out).not.toContain(STUB_SECRET_VALUE);
    expect(Object.keys(await services())).toEqual(["neon"]);
  });
});
