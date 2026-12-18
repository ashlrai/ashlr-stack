import { expect, test } from "bun:test";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const ROOT = realpathSync(new URL("../", import.meta.url));
const DOC = resolve(ROOT, "docs/apply-placeholder-terminology.md");

function relativeMarkdownFileLinks(markdown: string): string[] {
  const destinations = [
    ...markdown.matchAll(/!?\[[^\]]*\]\(\s*<?([^\s)>]+)>?(?:\s+[^)]*)?\)/g),
    ...markdown.matchAll(/^\s{0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/gm),
  ];
  return destinations
    .map((match) => match[1])
    .filter((target) => !/^(?:[a-z][a-z\d+.-]*:|\/|#|\?)/i.test(target))
    .filter((target) => target.split(/[?#]/, 1)[0].toLowerCase().endsWith(".md"));
}

// docs/apply-placeholder-terminology.md absorbed the former
// docs/apply-changelog-terminology.md coverage; keep the offline repo-relative
// Markdown link check on the surviving guide.
test("the apply changelog terminology guide's relative Markdown links resolve inside the repository", () => {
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
