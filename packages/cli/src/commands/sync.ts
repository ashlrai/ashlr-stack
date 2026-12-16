import { readConfig, syncToPlatform } from "@ashlr/stack-core";
import { defineCommand } from "citty";
import { requirePhantom } from "../lib/phantom-preflight.ts";
import { closestName } from "../lib/unknown-flags.ts";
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
      const hint = near ? ` Did you mean ${near}?` : "";
      outroError(
        `Unsupported platform "${args.platform}": Stack only syncs secrets to deployment platforms supported by \`phantom sync\` (${SUPPORTED.join(", ")}).${hint} Run \`stack sync --platform ${near ?? SUPPORTED[0]}\`.`,
      );
      return;
    }
    await requirePhantom();
    const config = await readConfig();
    const entry = config.services[args.platform];
    if (!entry?.resource_id) {
      outroError(
        `No ${args.platform} project found in .stack.toml. Run \`stack add ${args.platform}\` first.`,
      );
      return;
    }
    await syncToPlatform(args.platform as Platform, entry.resource_id);
    outro(colors.green(`Secrets synced to ${args.platform}.`));
  },
});
