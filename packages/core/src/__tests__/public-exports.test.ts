import { expect, test } from "bun:test";
import {
  CONFIG_FILENAME,
  type DetectedService,
  SYNC_STAGES,
  type SyncStageName,
  assertProjectInitialized,
  configFilename,
  ensureInitialized,
  toServiceEntry,
} from "@ashlr/stack-core";
import { ensureInitialized as phantomPreflight } from "@ashlr/stack-core/phantom";

test("0.3.16 core consumers can import the config, detection and stage helpers", () => {
  expect(configFilename()).toBe(CONFIG_FILENAME);
  const detected: DetectedService = toServiceEntry("sentry", ["SENTRY_DSN"]);
  expect(detected.provider).toBe("sentry");
  const stage: SyncStageName = "transform";
  expect(SYNC_STAGES).toContain(stage);
});

test("both legacy initialization imports use the metadata-only preflight", () => {
  expect(ensureInitialized).toBe(assertProjectInitialized);
  expect(phantomPreflight).toBe(assertProjectInitialized);
});
