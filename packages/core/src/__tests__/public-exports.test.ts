import { expect, test } from "bun:test";
import {
  CONFIG_FILENAME,
  type DetectedService,
  configFilename,
  toServiceEntry,
} from "@ashlr/stack-core";

test("0.3.16 core consumers can import the config and detection helpers", () => {
  expect(configFilename()).toBe(CONFIG_FILENAME);
  const detected: DetectedService = toServiceEntry("sentry", ["SENTRY_DSN"]);
  expect(detected.provider).toBe("sentry");
});
