import { describe, expect, test } from "bun:test";
import { emptyConfig } from "../config.ts";
import { buildListReport, listLines, plain } from "../list.ts";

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

describe("buildListReport", () => {
  test("emits the list/v1 shape with secret names only", () => {
    expect(buildListReport(withService())).toEqual({
      schema: "ashlr.stack.list/v1",
      project_id: "stk_human01",
      template: null,
      services: [
        {
          name: "openai",
          provider: "openai",
          resource_id: "proj_1",
          region: "us",
          secrets: ["OPENAI_API_KEY"],
          mcp: "openai-mcp",
        },
      ],
    });
  });
});
