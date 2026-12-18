import { expect, test } from "bun:test";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { extractMarkdownLinks, stripMarkdownCode } from "./repo-hygiene.ts";

const ROOT = realpathSync(new URL("../", import.meta.url));
const DOC = resolve(ROOT, "docs/phantom-wire-example-boundaries.md");

function relativeFileLinks(markdown: string): string[] {
  return extractMarkdownLinks(stripMarkdownCode(markdown))
    .filter((target) => !/^(?:[#?]|[a-z][a-z\d+.-]*:|\/\/)/i.test(target))
    .filter((target) => {
      const file = decodeURIComponent((target.split(/[?#]/, 1)[0] ?? "").trim());
      return file.length > 0;
    });
}

test("docs/phantom-wire-example-boundaries.md resolves every relative file link from its own directory", () => {
  const markdown = readFileSync(DOC, "utf8");
  const links = relativeFileLinks(markdown);

  expect(links.length).toBeGreaterThan(0);

  const broken: string[] = [];
  for (const target of links) {
    const file = decodeURIComponent((target.split(/[?#]/, 1)[0] ?? "").trim());
    const path = resolve(dirname(DOC), file);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      broken.push(`broken link: ${target}`);
      continue;
    }
    const location = relative(ROOT, realpathSync(path));
    if (isAbsolute(location) || location === ".." || location.startsWith(`..${sep}`)) {
      broken.push(`broken link: ${target}`);
    }
  }

  expect(broken).toEqual([]);
});

test("docs/phantom-wire-example-boundaries.md link check reports the broken relative target", () => {
  const fixture = [
    "[Guide](phantom-wire-example-review.md)",
    "[API](../packages/core/src/index.ts#L1)",
    "[CLI](../packages/cli/src/commands/apply.ts?view=source)",
    "[Missing](./missing-boundaries-fixture.md)",
    "[Same page](#one-obvious-path)",
    "[External](https://example.invalid/broken.md)",
    "`[Code](./ignored-in-code.md)`",
  ].join("\n");

  const broken = relativeFileLinks(fixture)
    .map((target) => ({ target, file: decodeURIComponent((target.split(/[?#]/, 1)[0] ?? "").trim()) }))
    .filter(({ file }) => !statSync(resolve(dirname(DOC), file), { throwIfNoEntry: false })?.isFile())
    .map(({ target }) => `broken link: ${target}`);

  expect(broken).toEqual(["broken link: ./missing-boundaries-fixture.md"]);
});
