import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Harness, setupFakePhantom } from "../../../core/src/__tests__/_harness.ts";
import { readConfig } from "../../../core/src/config.ts";
import { tmpDirs } from "./_cli.ts";
import { runWithStubs } from "./_stub-providers.ts";

/**
 * `stack doctor --fix` on a project with two services on one provider (a
 * production and a staging database, say). Each service keeps its own
 * resource: re-wiring one must not rewrite the other's entry.
 */

const newTmp = tmpDirs();

let h: Harness;
let dir: string;

beforeEach(() => {
  // Empty vault: both services' secrets are missing, so both fail and are fixable.
  h = setupFakePhantom({});
  dir = newTmp("stack-doctor-fix-shared-");
  writeFileSync(
    join(dir, ".stack.toml"),
    `[stack]
version = "1"

[services.mail]
provider = "sendgrid"
resource_id = "res-mail"
secrets = ["SENDGRID_API_KEY"]

[services.alerts]
provider = "sendgrid"
resource_id = "res-alerts"
secrets = ["SENDGRID_ALERTS_KEY"]

[[environments]]
name = "dev"
default = true
`,
  );
  writeFileSync(join(dir, ".stack.local.toml"), `[stack]\nproject_id = "stk_test01"\n`);
});

afterEach(() => h.cleanup());

describe("stack doctor --fix with two services on one provider", () => {
  test("re-wires each service against its own resource", async () => {
    const { out } = runWithStubs(
      { sendgrid: { secrets: ["KEY_{id}"], unhealthy: true } },
      ["doctor", "--fix"],
      dir,
    );

    const after = (await readConfig(dir)).services;
    expect(Object.keys(after).sort()).toEqual(["alerts", "mail"]);
    expect(after.mail?.resource_id).toBe("res-mail");
    expect(after.alerts?.resource_id).toBe("res-alerts");
    // Each entry lists what its own resource materialized.
    expect(after.mail?.secrets).toEqual(["KEY_RES_MAIL"]);
    expect(after.alerts?.secrets).toEqual(["KEY_RES_ALERTS"]);
    expect(out).toContain("mail re-wired");
    expect(out).toContain("alerts re-wired");
  });
});
