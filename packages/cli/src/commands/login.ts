import {
  type ProviderContext,
  ProviderNotFoundError,
  getProvider,
  headlessAuthError,
  listProviderNames,
} from "@ashlr/stack-core";
import { defineCommand } from "citty";
import { closestName } from "../lib/unknown-flags.ts";
import { colors, intro, logEvent, outro, outroError } from "../ui.ts";

export const loginCommand = defineCommand({
  meta: {
    name: "login",
    description: "Refresh OAuth / PAT credentials for a specific provider.",
  },
  args: {
    service: { type: "positional", required: true, description: "Provider name." },
  },
  async run({ args }) {
    intro(`stack login ${args.service}`);
    try {
      const provider = await getProvider(args.service);
      const ctx: ProviderContext = {
        cwd: process.cwd(),
        interactive: process.stdout.isTTY === true,
        log: logEvent,
      };
      // No terminal (agent, CI): name the command a person has to run, as
      // `stack add` does, instead of stopping at "no valid key".
      await provider.login(ctx).catch((err: unknown) => {
        throw headlessAuthError(err, provider, ctx.interactive, "login");
      });
      outro(colors.green(`${provider.displayName}: signed in.`));
    } catch (err) {
      if (err instanceof ProviderNotFoundError) {
        const near = closestName(String(args.service), listProviderNames());
        const message = near
          ? `Unknown provider "${args.service}" (not in the Stack catalog). Did you mean ${near}? Run \`stack login ${near}\`, or \`stack providers\` to list all supported providers.`
          : `No provider registered for "${args.service}" in the Stack catalog. Run \`stack providers\` to see valid names, then run \`stack login <provider>\`.`;
        outroError(message, err);
        return;
      }
      outroError((err as Error).message, err);
    }
  },
});
