import { expect, test } from "bun:test";
import { buildRecommendReport } from "../../core/src/reports.ts";
import { POST } from "../src/pages/api/recommend.ts";

function recommend(body: object) {
  const request = new Request("https://stack.ashlr.ai/api/recommend", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return POST({ request } as Parameters<typeof POST>[0]);
}

test("site recommendations match CLI rankings and JSON fields with site guidance", async () => {
  const query = "  postgres database and stripe payments  ";
  const report = buildRecommendReport({ query, k: "2", category: "Database" });
  if (!report.ok) throw new Error("Expected CLI recommendations");
  const response = await recommend({ query, k: "2", category: "Database" });
  const expected = JSON.parse(JSON.stringify(report.output));
  const names = report.hits.slice(0, 3).map(({ provider }) => provider.name);
  const [guidance] = report.output.guidance.split("Apply a chosen set with:");
  expect(response.status).toBe(200);
  expect(await response.json()).toStrictEqual({
    ...expected,
    guidance: `${guidance}Apply a chosen set with: stack add ${names.join(" ")} (or supply your own list).`,
  });
});

test("a site category with no matches still returns unfiltered category rankings", async () => {
  const response = await recommend({ query: "stripe payments", category: "payments" });
  expect(response.status).toBe(200);
  const payload = await response.json();
  expect(payload.hits).toEqual([]);
  expect(payload.byCategory.Payments[0].name).toBe("stripe");
  expect(payload.guidance).toStartWith("No strong matches.");
});
