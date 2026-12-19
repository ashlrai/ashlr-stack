import { phantomInstallCommand, phantomInstallFix } from "@ashlr/stack-core/errors";

/** One suggested action, shared by terminal output and versioned JSON. */
export interface NextStep {
  summary: string;
  /** A command to run explicitly; null means no command is needed. */
  command: string | null;
}

export const INIT_STEP: NextStep = { summary: "Set up this project.", command: "stack init" };
/**
 * Windows has no install command for Phantom, only a release download, so the
 * step there is a sentence naming the page (`command: null`).
 */
const phantomCommand = phantomInstallCommand();
export const INSTALL_STEP: NextStep = phantomCommand
  ? { summary: "Install Phantom for secret storage.", command: phantomCommand }
  : { summary: `${phantomInstallFix()}; Stack stores secrets in it.`, command: null };
export const PROVIDERS_STEP: NextStep = {
  summary: "Choose a service to add.",
  command: "stack providers",
};

export function formatNextStep(step: NextStep): string {
  return `Next step: ${step.summary}${step.command ? ` Run \`${step.command}\`.` : ""}`;
}
