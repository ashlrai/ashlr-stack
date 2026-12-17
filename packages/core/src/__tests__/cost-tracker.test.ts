import { describe, expect, test } from "bun:test";
import { CostTracker, defaultCostTracker } from "../ai/cost-tracker.ts";

/**
 * Behavior contract of the CostTracker behind `stack`'s "you offloaded N
 * tokens to your laptop" reporting. Local backends are free by default and a
 * registered rate card prices usage per million tokens; the summary is what
 * the CLI renders, so totals, per-backend aggregation and reset semantics are
 * pinned here.
 */

describe("CostTracker.recordUsage", () => {
  test("an unregistered backend is free", () => {
    const tracker = new CostTracker();
    const rec = tracker.recordUsage("local-slm", 1_000_000, 500_000);
    expect(rec.costUsd).toBe(0);
    expect(rec.backend).toBe("local-slm");
    expect(rec.inputTokens).toBe(1_000_000);
    expect(rec.outputTokens).toBe(500_000);
    expect(typeof rec.at).toBe("number");
  });

  test("a registered rate card prices input and output tokens per million", () => {
    const tracker = new CostTracker();
    tracker.setRate("remote", { inputPer1M: 3, outputPer1M: 15 });
    const rec = tracker.recordUsage("remote", 2_000_000, 100_000);
    // 2M input * $3 + 0.1M output * $15 = $6 + $1.50
    expect(rec.costUsd).toBeCloseTo(7.5, 10);
  });

  test("zero-token calls still record a call with zero cost", () => {
    const tracker = new CostTracker();
    tracker.setRate("remote", { inputPer1M: 3, outputPer1M: 15 });
    const rec = tracker.recordUsage("remote", 0, 0);
    expect(rec.costUsd).toBe(0);
    expect(tracker.getSummary().perBackend.remote.calls).toBe(1);
  });
});

describe("CostTracker.getSummary", () => {
  test("aggregates totals and per-backend breakdown across records", () => {
    const tracker = new CostTracker();
    tracker.setRate("remote", { inputPer1M: 1, outputPer1M: 2 });
    tracker.recordUsage("local", 100, 50);
    tracker.recordUsage("remote", 1_000_000, 500_000);
    tracker.recordUsage("remote", 2_000_000, 0);

    const summary = tracker.getSummary();
    expect(summary.totalInputTokens).toBe(3_000_100);
    expect(summary.totalOutputTokens).toBe(500_050);
    // remote: 1M*1 + .5M*2 = 2; 2M*1 = 2 → 4 total. local is unregistered → 0.
    expect(summary.totalCostUsd).toBeCloseTo(4, 10);
    expect(summary.perBackend.local).toEqual({
      inputTokens: 100,
      outputTokens: 50,
      costUsd: 0,
      calls: 1,
    });
    expect(summary.perBackend.remote).toEqual({
      inputTokens: 3_000_000,
      outputTokens: 500_000,
      costUsd: 4,
      calls: 2,
    });
  });

  test("a rate change does not reprice earlier records", () => {
    const tracker = new CostTracker();
    tracker.recordUsage("remote", 1_000_000, 0);
    tracker.setRate("remote", { inputPer1M: 10, outputPer1M: 0 });
    tracker.recordUsage("remote", 1_000_000, 0);
    const summary = tracker.getSummary();
    expect(summary.perBackend.remote.calls).toBe(2);
    expect(summary.totalCostUsd).toBeCloseTo(10, 10);
  });

  test("each call returns a fresh aggregate, not shared state", () => {
    const tracker = new CostTracker();
    tracker.recordUsage("local", 1, 2);
    const first = tracker.getSummary();
    tracker.recordUsage("local", 3, 4);
    const second = tracker.getSummary();
    expect(first.totalInputTokens).toBe(1);
    expect(second.totalInputTokens).toBe(4);
  });

  test("a backend named like an object prototype key is just a backend", () => {
    const tracker = new CostTracker();
    tracker.recordUsage("__proto__", 10, 20);
    tracker.recordUsage("constructor", 1, 1);
    const summary = tracker.getSummary();
    expect(Object.keys(summary.perBackend).sort()).toEqual(["__proto__", "constructor"]);
    expect(summary.perBackend.__proto__).toEqual({
      inputTokens: 10,
      outputTokens: 20,
      costUsd: 0,
      calls: 1,
    });
    // No leakage onto Object.prototype.
    expect(({} as Record<string, unknown>).inputTokens).toBeUndefined();
    expect(({} as Record<string, unknown>).calls).toBeUndefined();
  });
});

describe("CostTracker.reset", () => {
  test("drops every record but keeps the rate card", () => {
    const tracker = new CostTracker();
    tracker.setRate("remote", { inputPer1M: 5, outputPer1M: 5 });
    tracker.recordUsage("remote", 1_000_000, 1_000_000);
    tracker.reset();
    expect(tracker.getSummary()).toEqual({
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCostUsd: 0,
      perBackend: {},
    });
    // Pricing survives a reset — the card is configuration, not usage.
    expect(tracker.recordUsage("remote", 1_000_000, 0).costUsd).toBeCloseTo(5, 10);
  });
});

describe("defaultCostTracker", () => {
  test("is a shared CostTracker instance", () => {
    expect(defaultCostTracker).toBeInstanceOf(CostTracker);
  });
});
