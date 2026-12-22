import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { ProviderContext } from "../providers/_base.ts";
import {
  collectRevealRefusals,
  credentialHealth,
  pastedLogin,
  tryRevealSecret,
} from "../providers/_helpers.ts";
import { type Harness, readVault, setupFakePhantom } from "./_harness.ts";

/**
 * The `_helpers` module backs every provider's PAT/API-key flow. Regressions
 * here would silently corrupt secret reads across the catalog.
 */

// Each case spawns the fake Phantom a few times; slow on a loaded runner.
setDefaultTimeout(30_000);

describe("provider helpers", () => {
  let h: Harness;
  beforeEach(() => {
    // Legacy headless reveal exercises the helper's own logic; the last test
    // below covers what Phantom Secrets 0.7.9 actually does.
    h = setupFakePhantom(
      { PRESENT_KEY: "hello-world", EMPTY_KEY: "" },
      { legacyHeadlessReveal: true },
    );
  });
  afterEach(() => h.cleanup());

  test("tryRevealSecret returns the value when present", async () => {
    expect(await tryRevealSecret("PRESENT_KEY")).toBe("hello-world");
  });

  test("tryRevealSecret returns undefined for an empty value", async () => {
    expect(await tryRevealSecret("EMPTY_KEY")).toBeUndefined();
  });

  test("tryRevealSecret returns undefined rather than throwing when phantom fails", async () => {
    // Never-stored key — phantom reveal returns an empty string, helper returns undefined.
    expect(await tryRevealSecret("NEVER_STORED_KEY")).toBeUndefined();
  });

  test("tryRevealSecret returns undefined when Phantom refuses headless reveal", async () => {
    h.cleanup();
    h = setupFakePhantom({ PRESENT_KEY: "hello-world" });
    const { value, refused } = await collectRevealRefusals(() => tryRevealSecret("PRESENT_KEY"));
    expect(value).toBeUndefined();
    // The refusal is recorded by name so doctor can say "stored, unverified".
    expect(refused).toEqual(["PRESENT_KEY"]);
    // Scoped per call: a later collection starts empty, and a bare call records nothing.
    await tryRevealSecret("PRESENT_KEY");
    expect((await collectRevealRefusals(async () => 1)).refused).toEqual([]);
  });

  test("concurrent collections keep their refusals apart", async () => {
    h.cleanup();
    h = setupFakePhantom({ PRESENT_KEY: "hello-world", OTHER_KEY: "x" });
    const [a, b] = await Promise.all([
      collectRevealRefusals(() => tryRevealSecret("PRESENT_KEY")),
      collectRevealRefusals(() => tryRevealSecret("OTHER_KEY")),
    ]);
    expect(a.refused).toEqual(["PRESENT_KEY"]);
    expect(b.refused).toEqual(["OTHER_KEY"]);
  });

  test("a readable or absent value records no refusal", async () => {
    const { refused } = await collectRevealRefusals(async () => {
      await tryRevealSecret("PRESENT_KEY");
      await tryRevealSecret("NEVER_STORED_KEY");
    });
    expect(refused).toEqual([]);
  });

  const acme = { name: "acme" };
  const ctxWith = (pasted: string, interactive = true): ProviderContext => ({
    cwd: h.dir,
    interactive,
    log: () => {},
    prompt: async () => pasted,
  });
  const pasteSpec = (verify: (token: string) => Promise<Record<string, string> | undefined>) => ({
    secretName: "ACME_TOKEN",
    verify,
    prompt: { message: "Paste your Acme token" },
    messages: { required: "Acme needs a token.", invalid: "Acme rejected that token." },
  });

  test("pastedLogin verifies the trimmed paste, stores it and returns the identity", async () => {
    const seen: string[] = [];
    const auth = await pastedLogin(
      ctxWith("  tok-1  "),
      acme,
      pasteSpec(async (token) => {
        seen.push(token);
        return { id: "u1" };
      }),
    );
    expect(auth).toEqual({ token: "tok-1", identity: { id: "u1" } });
    expect(seen).toEqual(["tok-1"]);
    expect((await readVault(h.dir)).ACME_TOKEN).toBe("tok-1");
  });

  test("pastedLogin refuses a headless session before prompting", async () => {
    let prompted = false;
    const ctx = {
      ...ctxWith("tok-1", false),
      prompt: async () => {
        prompted = true;
        return "tok-1";
      },
    };
    const err = await pastedLogin(
      ctx,
      acme,
      pasteSpec(async () => ({ id: "u1" })),
    ).catch((e) => e);
    expect(err).toMatchObject({ code: "ACME_AUTH_REQUIRED" });
    expect(prompted).toBe(false);
  });

  test("pastedLogin stores nothing when the provider rejects the paste", async () => {
    const err = await pastedLogin(
      ctxWith("bad"),
      acme,
      pasteSpec(async () => undefined),
    ).catch((e) => e);
    expect(err).toMatchObject({ code: "ACME_AUTH_INVALID" });
    expect((await readVault(h.dir)).ACME_TOKEN).toBeUndefined();
  });

  test("pastedLogin reports an empty paste as required only when `empty` is set", async () => {
    const calls: string[] = [];
    const spec = pasteSpec(async (token) => {
      calls.push(token);
      return undefined;
    });
    const withEmpty = { ...spec, messages: { ...spec.messages, empty: "Nothing was pasted." } };
    expect(await pastedLogin(ctxWith(" "), acme, withEmpty).catch((e) => e)).toMatchObject({
      code: "ACME_AUTH_REQUIRED",
    });
    expect(calls).toEqual([]);
    // Without `empty`, the provider's verify decides, as the PAT providers always did.
    expect(await pastedLogin(ctxWith(" "), acme, spec).catch((e) => e)).toMatchObject({
      code: "ACME_AUTH_INVALID",
    });
    expect(calls).toEqual([""]);
  });

  test("credentialHealth reports a missing, rejected and accepted credential", async () => {
    const ctx = ctxWith("");
    expect(
      await credentialHealth(ctx, "acme", "NEVER_STORED_KEY", async () => true, "token"),
    ).toEqual({ kind: "error", detail: "NEVER_STORED_KEY missing from vault" });
    // Phantom never replaces a stored secret, so the fix names both commands.
    expect(
      await credentialHealth(ctx, "acme", "PRESENT_KEY", async () => undefined, "token"),
    ).toEqual({
      kind: "error",
      detail:
        "token did not verify: acme rejected it, or could not be reached. Retry when online; if it was revoked, run `phantom remove PRESENT_KEY` in your terminal, then `stack login acme`.",
    });
    const seen: string[] = [];
    const ok = await credentialHealth(
      ctx,
      "acme",
      "PRESENT_KEY",
      async (value) => {
        seen.push(value);
        return { id: "u1" };
      },
      "token",
    );
    expect(ok).toMatchObject({ kind: "ok" });
    expect(seen).toEqual(["hello-world"]);
  });
});
