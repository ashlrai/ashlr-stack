import { describe, expect, test } from "bun:test";
import { emptyConfig } from "../config.ts";
import { listLines, plain, statusLines } from "../human.ts";

function withService() {
  const config = emptyConfig();
  config.stack.project_id = "stk_human01";
  config.services.openai = {
    provider: "openai",
    secrets: ["OPENAI_API_KEY"],
    resource_id: "proj_1",
    region: "us",
    mcp: "openai-mcp",
    created_at: "1970-01-01T00:00:00Z",
  };
  return config;
}

describe("listLines", () => {
  test("empty stack points at `stack add`", () => {
    expect(listLines(emptyConfig())).toEqual(["No services yet. Try `stack add supabase`."]);
  });

  test("renders project, services, region, mcp and secrets without colour codes", () => {
    expect(listLines(withService()).join("\n")).toBe(
      [
        "",
        "  stk_human01  (1 services)",
        "",
        "  ● openai @us mcp:openai-mcp",
        "    resource: proj_1   secrets: OPENAI_API_KEY",
        "",
      ].join("\n"),
    );
  });

  test("applies the supplied paint", () => {
    const paint = { ...plain, bold: (s: string) => `<b>${s}</b>` };
    expect(listLines(withService(), paint)[1]).toBe("<b>  stk_human01  </b>(1 services)");
  });
});

describe("statusLines", () => {
  test("a project with no config points at init", () => {
    const text = statusLines({
      hasStack: false,
      config: undefined,
      phantomInstalled: false,
      secretCount: null,
    }).join("\n");
    expect(text).toContain("missing — run `stack init`");
    expect(text).toContain("not installed");
    expect(text).toContain("0 configured");
    expect(text).toContain("Next step:");
  });

  test("lists services and the vault count", () => {
    const text = statusLines({
      hasStack: true,
      config: withService(),
      phantomInstalled: true,
      secretCount: 3,
    }).join("\n");
    expect(text).toContain("stk_human01");
    expect(text).toContain("3 secrets in vault");
    expect(text).toContain("1 configured");
    expect(text).toContain("· openai         proj_1");
  });
});
