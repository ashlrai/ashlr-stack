/**
 * Offline providers for tests that run a provisioning command (`stack swap`,
 * `stack templates apply`) to completion in a spawned CLI.
 *
 * `runWithStubs` preloads this file into the child, where the body below
 * replaces each provider named in `STACK_TEST_STUB_PROVIDERS` with one that
 * logs in, provisions and materializes without a network or a prompt. The
 * rest of the run is real: the command, the pipeline, `.stack.toml` and the
 * fake `phantom` on PATH.
 */

import { spawnSync } from "node:child_process";
import type { Provider } from "../../../core/src/providers/_base.ts";
import { providers } from "../../../core/src/providers/index.ts";
import { CLI_ENTRY } from "./_cli.ts";

/**
 * Per provider: the secret names it materializes (`{id}` stands for the
 * resource id), `fail` to refuse the login,
 * or `unhealthy` to make every healthcheck report an error.
 */
export type ProviderStubs = Record<
  string,
  { secrets?: string[]; fail?: boolean; unhealthy?: boolean }
>;

/** The value every stub secret gets, so a test can assert it is never printed. */
export const STUB_SECRET_VALUE = "stub-value-not-real";

const ENV_KEY = "STACK_TEST_STUB_PROVIDERS";

function stubProvider(name: string, spec: ProviderStubs[string]): Provider {
  return {
    name,
    displayName: name,
    category: "database",
    authKind: "api_key",
    async login() {
      if (spec.fail) throw new Error(`${name} refused the stub login`);
      return { token: "stub-token-not-real", identity: { id: `${name}-user` } };
    },
    ...(spec.unhealthy
      ? { healthcheck: async () => ({ kind: "error" as const, detail: "stub unhealthy" }) }
      : {}),
    async provision(_ctx, _auth, opts) {
      const id = opts?.existingResourceId ?? `${name}-res-1`;
      return { id, displayName: id };
    },
    async materialize(_ctx, resource) {
      // `{id}` in a secret name becomes the resource id, so two resources of
      // one provider materialize distinct secrets.
      const names = (spec.secrets ?? [`${name.toUpperCase()}_API_KEY`]).map((key) =>
        key.replace("{id}", resource.id.toUpperCase().replace(/-/g, "_")),
      );
      return { secrets: Object.fromEntries(names.map((key) => [key, STUB_SECRET_VALUE])) };
    },
  };
}

const requested = process.env[ENV_KEY];
if (requested) {
  for (const [name, spec] of Object.entries(JSON.parse(requested) as ProviderStubs)) {
    providers[name] = async () => stubProvider(name, spec);
  }
}

/** Run `stack <args>` in `cwd` with `stubs` standing in for those providers. */
export function runWithStubs(
  stubs: ProviderStubs,
  args: string[],
  cwd: string,
): { code: number | null; out: string } {
  const r = spawnSync(process.execPath, ["--preload", import.meta.path, CLI_ENTRY, ...args], {
    encoding: "utf8",
    cwd,
    env: {
      ...process.env,
      HOME: cwd,
      NO_COLOR: "1",
      CI: "1",
      STACK_NO_UPDATE_CHECK: "1",
      STACK_TELEMETRY: "0",
      [ENV_KEY]: JSON.stringify(stubs),
    },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}
