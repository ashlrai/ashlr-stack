// Keeps docs/phantom-wiring-status.md, the one page on Phantom wiring in
// `stack apply`, aligned with what phantom-wire.ts actually generates. The doc
// links to files, not line numbers: earlier pages pinned `#L<n>` anchors that
// silently drifted as the source changed.
import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WEBHOOK_PROVIDERS, webhookStubFor } from "../ai/phantom-wire.ts";

const docPath = fileURLToPath(
  new URL("../../../../docs/phantom-wiring-status.md", import.meta.url),
);
const doc = readFileSync(docPath, "utf-8");
const prose = doc.replace(/\s+/g, " ");

function tableRow(provider: string): string[] {
  const row = doc.split("\n").find((line) => line.startsWith(`| ${provider} |`));
  expect(row, `no table row for ${provider}`).toBeDefined();
  return (row as string)
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.trim());
}

describe("docs/phantom-wiring-status.md", () => {
  it("states that recipe and webhook signature verification are not implemented", () => {
    expect(prose).toContain("**Signature verification is not implemented.**");
    expect(prose).toContain("Recipe signature verification is **not implemented**");
    expect(prose).toContain("webhook signature verification is **not implemented**");
    expect(prose).toContain("it is a reminder, not a verifier");
  });

  it("lists exactly the providers that get a webhook example", () => {
    const rows = doc
      .split("\n")
      .filter((line) => /^\| [a-z]+ \| `/.test(line))
      .map((line) => line.split("|")[1]?.trim());
    expect(new Set(rows)).toEqual(WEBHOOK_PROVIDERS);
  });

  it.each([...WEBHOOK_PROVIDERS])(
    "matches the generated %s example's header, secret and hint",
    (provider) => {
      const stub = webhookStubFor(provider);
      const [, header, secret, hint] = tableRow(provider);
      expect(header).toBe(`\`${stub.match(/req\.headers\.get\("([^"]+)"\)/)?.[1]}\``);
      expect(secret).toBe(`\`${stub.match(/phantom reveal ([A-Z_]+)/)?.[1]}\``);
      // The hint cell quotes the first code span of the stub's verification hint.
      const hintLine = stub.match(/\/\/ {3}\/\/ (.+)\n\/\/ {3}\/\/ Verify over/)?.[1] ?? "";
      expect(hint).toBe(`\`${hintLine.match(/`([^`]+)`/)?.[1]}\``);
      // Every generated line, handler and TODO included, is a comment.
      const code = stub.split("\n").filter((l) => l.trim() !== "" && !l.startsWith("//"));
      expect(code).toEqual([]);
    },
  );

  it("quotes the generated Stripe handler verbatim", () => {
    const excerpt = doc.match(/```ts\n([\s\S]*?)\n```/)?.[1];
    expect(excerpt).toBeDefined();
    expect(excerpt).toContain("// export async function handleStripeWebhook");
    expect(excerpt).toContain("TODO(security): signature verification is NOT implemented here.");
    expect(webhookStubFor("stripe")).toContain(`${excerpt}\n`);
  });

  it("links only to files that exist, without line anchors", () => {
    const links = [...doc.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1] as string);
    const local = links.filter((href) => !/^[a-z]+:/.test(href));
    expect(local.length).toBeGreaterThan(0);
    for (const href of local) {
      expect(href, `${href} pins a line number`).not.toMatch(/#L\d+/);
      const target = resolve(dirname(docPath), href.split("#")[0] as string);
      expect(existsSync(target), `${href} does not resolve`).toBe(true);
    }
  });
});
