import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const WIRING_GUIDE_URL = new URL("../docs/phantom-wiring-status.md", import.meta.url);
const EXAMPLE_WARNING =
  "The examples do not retrieve a secret or verify a signature. This is the handler part of the generated Stripe example:";
const EXAMPLE_START = "```ts\n// export async function handleStripeWebhook";

function warningAppearsBeforeExample(markdown: string): void {
  const warning = markdown.indexOf(EXAMPLE_WARNING);
  if (warning < 0) {
    throw new Error("The wiring guide is missing the example warning");
  }

  const example = markdown.indexOf(EXAMPLE_START);
  if (example < 0) {
    throw new Error("The wiring guide is missing the documented Stripe example");
  }

  if (warning > example) {
    throw new Error("The wiring guide places the example warning below the example it qualifies");
  }
}

test("the wiring guide keeps the example warning before the Stripe example it qualifies", () => {
  const markdown = readFileSync(WIRING_GUIDE_URL, "utf8");
  expect(() => warningAppearsBeforeExample(markdown)).not.toThrow();
});

test("the example warning check fails when the warning is removed or moved below the Stripe example", () => {
  const markdown = readFileSync(WIRING_GUIDE_URL, "utf8");
  const example = markdown.indexOf(EXAMPLE_START);

  expect(example).toBeGreaterThanOrEqual(0);
  expect(() => warningAppearsBeforeExample(markdown.replace(EXAMPLE_WARNING, ""))).toThrow(
    "The wiring guide is missing the example warning",
  );

  expect(() =>
    warningAppearsBeforeExample(
      markdown.replace(EXAMPLE_WARNING, "").replace(EXAMPLE_START, `${EXAMPLE_START}\n\n${EXAMPLE_WARNING}`),
    ),
  ).toThrow("The wiring guide places the example warning below the example it qualifies");
});
