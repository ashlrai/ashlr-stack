import { readConfig, serviceNameForProvider } from "@ashlr/stack-core/config";
import { closestName } from "@ashlr/stack-core/errors";
import { syncToPlatform } from "@ashlr/stack-core/phantom";
import { defineCommand } from "citty";
import { requirePhantom } from "../lib/phantom-preflight.ts";
import { colors, intro, outro, outroError } from "../ui.ts";

const SUPPORTED = ["vercel", "railway", "fly"] as const;
type Platform = (typeof SUPPORTED)[number];

export const syncCommand = defineCommand({
  meta: {
    name: "sync",
    description: "Push secrets to a deployment platform (via phantom sync).",
  },
  args: {
    platform: {
      type: "string",
      required: true,
      description: `One of: ${SUPPORTED.join(", ")}`,
    },
  },
  async run({ args }) {
    intro(`stack sync ${args.platform}`);
    // Reject an unknown platform before asking for Phantom: the platform list
    // does not depend on it, and an agent should get the real error first.
    if (!SUPPORTED.includes(args.platform as Platform)) {
      const near = closestName(String(args.platform), [...SUPPORTED]);
      outroError(
        `Unsupported platform "${args.platform}"; nothing was synced.${near ? ` Did you mean ${near}?` : ""} Use one of ${SUPPORTED.join(", ")}, for example \`stack sync --platform vercel\`.`,
      );
      return;
    }
    await requirePhantom();
    const config = await readConfig();
    // The platform's service may be named differently (`[services.web]` with
    // `provider = "vercel"`), so find it by provider, not by name.
    const serviceName = serviceNameForProvider(config, args.platform);
    const entry = serviceName ? config.services[serviceName] : undefined;
    if (!entry?.resource_id) {
      outroError(
        `No ${args.platform} project in .stack.toml, so there is nowhere to sync to. Run \`stack add ${args.platform}\`, then \`stack sync --platform ${args.platform}\` again.`,
      );
      return;
    }
    await syncToPlatform(args.platform as Platform, entry.resource_id);
    outro(colors.green(`Secrets synced to ${args.platform}.`));
  },
});
