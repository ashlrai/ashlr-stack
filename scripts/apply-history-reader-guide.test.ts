import { expect, test } from "bun:test";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const ROOT = realpathSync(new URL("../", import.meta.url));
const DOC = resolve(ROOT, "docs/apply-history-reader-guide.md");

function relativeMarkdownFileLinks(markdown: string): string[] {
  return [...markdown.matchAll(/!?(?:\[[^\]]*\]\(\s*<?([^\s)>]+)>?(?:\s+[^)]*)?\))/g)]
    .map((match) => match[1])
    .filter((target): target is string => Boolean(target))
    .filter((target) => !/^(?:[a-z][a-z\d+.-]*:|\/|#|\?)/i.test(target))
    .filter((target) => target.split(/[?#]/, 1)[0].toLowerCase().endsWith(".md"));
}

test("docs/apply-history-reader-guide.md resolves every relative Markdown link inside the repository", () => {
  const markdown = readFileSync(DOC, "utf8");
  const links = relativeMarkdownFileLinks(markdown);

  expect(links.length).toBeGreaterThan(0);

  const broken: string[] = [];
  for (const target of links) {
    const path = resolve(dirname(DOC), decodeURIComponent(target.split(/[?#]/, 1)[0]));
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      broken.push(`missing file: ${target}`);
      continue;
    }
    const location = relative(ROOT, realpathSync(path));
    if (isAbsolute(location) || location === ".." || location.startsWith(`..${sep}`)) {
      broken.push(`outside repository: ${target}`);
    }
  }

  expect(broken).toEqual([]);
});
