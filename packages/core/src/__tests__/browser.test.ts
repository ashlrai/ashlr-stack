import { describe, expect, it } from "bun:test";
import { openBrowser, openerFor } from "../browser.ts";

describe("openerFor", () => {
  const url = "https://example.com/authorize?client_id=a&state=b c";

  it("uses the platform's native opener with the URL as a single argument", () => {
    expect(openerFor("darwin", url)).toEqual(["open", [url]]);
    expect(openerFor("linux", url)).toEqual(["xdg-open", [url]]);
    expect(openerFor("freebsd", url)).toEqual(["xdg-open", [url]]);
  });

  it("avoids cmd.exe on Windows so `&` in the URL is never shell-parsed", () => {
    const [cmd, args] = openerFor("win32", url);
    expect(cmd).toBe("rundll32");
    expect(args).toEqual(["url.dll,FileProtocolHandler", url]);
  });
});

describe("openBrowser", () => {
  it("resolves to a boolean and never rejects", async () => {
    // The opener may or may not exist on the host; the contract is no throw.
    expect(typeof (await openBrowser("about:blank"))).toBe("boolean");
  }, 15_000);
});
