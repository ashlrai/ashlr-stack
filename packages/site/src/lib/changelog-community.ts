const RETIRED_INVITE = "[The Dev Shack](https://discord.gg/jBQrSU6XeD)";
const CURRENT_INVITE = "https://discord.gg/rtBcPuDJxG";

// Keep historical release notes and their byte-for-byte mirror intact. Only the
// public changelog page directs readers to today's support community.
export function refreshChangelogCommunityLink(markdown: string): string {
  return markdown.replaceAll(
    RETIRED_INVITE,
    `The Dev Shack ([current community: Ashlr Engineering Lab](${CURRENT_INVITE}))`,
  );
}
