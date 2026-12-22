import { ProviderNotFoundError, StackError } from "@ashlr/stack-core/errors";
import { headlessAuthError } from "@ashlr/stack-core/pipeline";
import { getProvider, listProviderNames } from "@ashlr/stack-core/providers";
import type { ProviderContext } from "@ashlr/stack-core/providers/_base";
import { defineCommand } from "citty";
import { providerOfService } from "../lib/not-in-stack.ts";
import { colors, intro, logEvent, outro, outroErrorFrom } from "../ui.ts";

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
      // Checked here so a typo suggests the full `stack login <name>` to run.
      const known = listProviderNames();
      if (!known.includes(args.service)) {
        // `stack login db` where db is a service name: point at its provider.
        const behind = await providerOfService(args.service);
        if (behind)
          throw new StackError(
            "PROVIDER_NOT_FOUND",
            `"${args.service}" is a service in this stack, not a provider; it uses ${behind}. Run \`stack login ${behind}\`.`,
            { hint: false },
          );
        throw new ProviderNotFoundError(args.service, known, undefined, "stack login");
      }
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
      outroErrorFrom(err);
    }
  },
});
