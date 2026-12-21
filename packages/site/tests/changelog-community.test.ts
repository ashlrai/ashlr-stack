import { expect, test } from "bun:test";
import { refreshChangelogCommunityLink } from "../src/lib/changelog-community";

const changelogUrl = new URL("../src/data/CHANGELOG.md", import.meta.url);

test("historical release notes keep the old name but link readers to today’s community", async () => {
  const source = await Bun.file(changelogUrl).text();
  const migrated = refreshChangelogCommunityLink(source);
  expect(source).toContain("The Dev Shack");
  expect(migrated).toContain("The Dev Shack");
  expect(migrated).toContain("[current community: Ashlr Engineering Lab](https://discord.gg/rtBcPuDJxG)");
  expect(migrated).not.toContain("https://discord.gg/jBQrSU6XeD");
});

test("the web-only migration leaves unrelated links and labels alone", () => {
  const unrelated = "The Dev Shack and [the roadmap](https://github.com/ashlrai/ashlr-stack).";
  expect(refreshChangelogCommunityLink(unrelated)).toBe(unrelated);
});
