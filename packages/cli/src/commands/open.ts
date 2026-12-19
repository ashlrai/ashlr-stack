import { getService, readConfig } from "@ashlr/stack-core/config";
import { getProvider } from "@ashlr/stack-core/providers";
import { defineCommand } from "citty";
import { openBrowser } from "../../../core/src/browser.ts";
import { notInStackMessage } from "../lib/not-in-stack.ts";
import { colors, intro, outro, outroError } from "../ui.ts";

export const openCommand = defineCommand({
  meta: { name: "open", description: "Open a service's dashboard in your browser." },
  args: {
    service: { type: "positional", required: true, description: "Service name." },
  },
  async run({ args }) {
    intro(`stack open ${args.service}`);
    const config = await readConfig();
    const entry = getService(config, args.service);
    if (!entry) {
      outroError(notInStackMessage(args.service, Object.keys(config.services)));
      return;
    }
    // A service can be named differently from its provider (`[services.web]`
    // with `provider = "vercel"`), so resolve the provider the entry names.
    const provider = await getProvider(entry.provider, args.service);
    const url = provider.dashboardUrl?.(entry);
    if (!url) {
      outroError(
        `${provider.displayName} has no dashboard URL configured. Run \`stack info ${args.service}\` for what Stack knows about it, or check the provider's console.`,
      );
      return;
    }

    if (await openBrowser(url)) {
      outro(colors.green(`Opening ${url}`));
      return;
    }
    // No opener on this machine (headless box, container, minimal PATH):
    // the URL is still the useful answer, so print it and succeed.
    outro("No browser available. You can open it by hand:");
    console.log(url);
  },
});
