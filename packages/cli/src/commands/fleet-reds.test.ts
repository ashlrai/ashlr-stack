import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCTOR_REPOS, type GhRunner } from "../lib/doctor-repos.ts";
import { collectFleetReds, failingTests, firstFailingTest } from "./fleet-reds.ts";

const fixtures = [
  [
    "vitest",
    " ❯ test/a.test.ts (2 tests | 1 failed)\n FAIL  test/a.test.ts > auth > rejects expiry\nAssertionError: private body",
    "test/a.test.ts > auth > rejects expiry",
  ],
  ["vitest verbose", " × rejects expiry 12ms\n × later failure 1ms", "rejects expiry"],
  [
    "node:test TAP",
    [
      "TAP version 13",
      "ok 1 - setup",
      "    ok 1 - accepts valid token",
      "    ok 2 - refreshes token",
      "    not ok 3 - rejects expiry",
      "not ok 2 - parent suite",
    ].join("\n"),
    "rejects expiry",
  ],
  [
    "node:test spec",
    "✔ accepts token (1.2ms)\n✖ rejects expiry (2.1ms)\n✖ rejects invalid signature (3ms)",
    "rejects expiry",
  ],
  [
    "nextest",
    "     PASS [ 0.002s] auth tests::accepts\n     FAIL [ 0.003s] auth tests::rejects_expiry\n FAIL [ 0.001s] auth tests::later",
    "auth tests::rejects_expiry",
  ],
];
for (const [format, log, expected] of fixtures) {
  test(`parses first ${format} failure with raw and gh-prefixed colored logs`, () => {
    expect(firstFailingTest(log!)).toBe(expected!);
    expect(
      firstFailingTest(
        log!
          .split("\n")
          .map((line) => `Test job\tRun tests\t2026-10-30T12:00:00.1234567Z \x1b[31m${line}\x1b[0m`)
          .join("\r\n"),
      ),
    ).toBe(expected!);
  });
}
test("node:test spec failure keeps the complete Unicode test name", () => {
  const names = [
    "rejeita sessão expirada — café ☕ 日本語 🚀",
    "обработка ошибки (retry) ✓ не падает",
    "名前 with (parens) and ✖ glyph",
  ];
  for (const name of names) {
    const spec = `✔ accepts token (1.2ms)\n✖ ${name} (2.1ms)\n✖ later failure (1ms)`;
    expect(firstFailingTest(spec)).toBe(name);
    // Nested suite indentation and GitHub timestamp + ANSI colour prefixes.
    const nested = `▶ suite\n  ✔ ok (1ms)\n  ✖ ${name} (2.1ms)\n▶ suite (3ms)`;
    expect(firstFailingTest(nested)).toBe(name);
    const gh = spec
      .split("\n")
      .map((line) => `Test job\tRun tests\t2026-11-09T12:00:00.1234567Z \x1b[31m${line}\x1b[0m`)
      .join("\r\n");
    expect(firstFailingTest(gh)).toBe(name);
  }
});

test("empty output has no failing test", () => {
  expect(firstFailingTest("")).toBeNull();
});
test("an unmarked TAP not ok line is reported as a failure", () => {
  const log = "not ok 1 - rejects expired token";
  expect(failingTests(log)).toEqual(["rejects expired token"]);
  expect(firstFailingTest(log)).toBe("rejects expired token");
});
test("TAP comments surrounding a failing assertion are excluded", () => {
  const lines = [
    "TAP version 13",
    "# not ok 99 - comment before the assertion",
    "    # not ok 98 - nested comment before the assertion",
    "    not ok 1 - rejects expired token",
    "    # not ok 97 - comment after the assertion",
    "# not ok 96 - comment after the assertion",
    "1..1",
  ];
  const ghLog = lines
    .map((line) => `Tests\tRun\t2026-11-09T12:00:00.0000000Z \u001b[31m${line}\u001b[0m`)
    .join("\r\n");
  for (const log of [lines.join("\n"), ghLog]) {
    expect(failingTests(log)).toEqual(["rejects expired token"]);
    expect(firstFailingTest(log)).toBe("rejects expired token");
  }
});
test("a TAP failure retains its full punctuation-rich description", () => {
  const description = "auth: rejects 'expired' tokens (401), e.g. user@example.com!";
  const line = `not ok 2 - ${description}`;
  for (const log of [
    line,
    `Tests\tRun\t2026-11-09T12:00:00.0000000Z \u001b[31m${line}\u001b[0m\r\n`,
  ]) {
    expect(failingTests(log)).toEqual([description]);
    expect(firstFailingTest(log)).toBe(description);
  }
});
test("a TAP failure preserves its Unicode description", async () => {
  const description = "rejeita sessão expirada — café ☕ 日本語 🚀";
  const tap = `TAP version 13\n    not ok 1 - ${description}\nnot ok 2 - later failure`;
  const ghLog = tap
    .split("\n")
    .map((line) => `Tests\tRun\t2026-11-09T12:00:00.0000000Z \u001b[31m${line}\u001b[0m`)
    .join("\r\n");
  for (const log of [tap, ghLog]) {
    expect(failingTests(log)).toEqual([description, "later failure"]);
    expect(firstFailingTest(log)).toBe(description);
    const report = await collectFleetReds(async (args, signal) =>
      args.includes("--job") ? log : client(args, signal),
    );
    expect(report.repos[0]?.runs?.[0]?.jobs?.[0]).toEqual({
      name: "Tests 1",
      firstFailingTest: description,
      logStatus: "parsed",
    });
  }
});
test("a CRLF-separated TAP failure has no trailing carriage return", () => {
  const log = [
    "TAP version 13",
    "ok 1 - accepts valid token",
    "not ok 2 - rejects expired token",
    "1..2",
    "",
  ].join("\r\n");
  expect(firstFailingTest(log)).toBe("rejects expired token");
});
test("finds a failure on the final line without a trailing newline", () => {
  expect(firstFailingTest("ok 1 - passing\nnot ok 2 - final failure")).toBe("final failure");
});
test("empty and blank test output reports no failures in any form", () => {
  const ts = "Test job\tRun tests\t2026-11-09T12:00:00.0000000Z ";
  for (const log of ["", "\n", "\r\n\r\n", "   \t \n  ", ts, `${ts}\r\n${ts}\x1b[31m\x1b[0m\r\n`]) {
    expect(failingTests(log)).toEqual([]);
    expect(firstFailingTest(log)).toBeNull();
  }
});
test("ordinary text containing not ok is not a TAP failure", () => {
  const text = [
    "The response was not ok 1 - retrying the request",
    "# diagnostic: not ok 2 - this is ordinary text",
  ].join("\n");
  for (const log of [
    text,
    text
      .split("\n")
      .map((line) => `Tests\tRun\t2026-11-09T12:00:00.0000000Z \u001b[31m${line}\u001b[0m`)
      .join("\r\n"),
  ]) {
    expect(failingTests(log)).toEqual([]);
    expect(firstFailingTest(log)).toBeNull();
    expect(failingTests(`${log}\nnot ok 3 - real failure`)).toEqual(["real failure"]);
    expect(firstFailingTest(`${log}\nnot ok 3 - real failure`)).toBe("real failure");
  }
});
test("the first of multiple TAP failures wins in log order", () => {
  const first = "not ok 2 - rejects expired token";
  const later = "not ok 3 - rejects invalid signature";
  expect(
    firstFailingTest(`TAP version 13\nok 1 - accepts valid token\n${first}\n${later}\n1..3`),
  ).toBe("rejects expired token");
  expect(firstFailingTest(`${later}\n${first}`)).toBe("rejects invalid signature");
});
test("two real test failures retain their order", () => {
  const first = "✖ auth rejects an expired session (2.1ms)";
  const second = "✖ billing rejects an invalid card (3.4ms)";
  for (const [lines, expected] of [
    [
      [first, second],
      ["auth rejects an expired session", "billing rejects an invalid card"],
    ],
    [
      [second, first],
      ["billing rejects an invalid card", "auth rejects an expired session"],
    ],
  ] as const) {
    const log = lines.join("\n");
    expect(failingTests(log)).toEqual([...expected]);
    expect(firstFailingTest(log)).toBe(expected[0]);
  }
});
test("a passing TAP description containing TODO is not reported as a failure", () => {
  const passing = "ok 1 - handles TODO items";
  for (const line of [
    passing,
    `Tests\tRun\t2026-11-09T12:00:00.0000000Z \u001b[32m${passing}\u001b[0m`,
  ]) {
    expect(failingTests(line)).toEqual([]);
    expect(firstFailingTest(line)).toBeNull();
    expect(failingTests(`${line}\nnot ok 2 - real failure`)).toEqual(["real failure"]);
  }
});
test("a passing TAP description containing not ok is not reported as a failure", () => {
  const passing = [
    "ok 1 - handles a not ok response",
    "ok 2 - renders not ok 99 - simulated failure",
  ];
  const failure = "not ok 3 - real failure";
  const ghLine = (line: string, color: number) =>
    `Tests\tRun\t2026-11-09T12:00:00.0000000Z \u001b[${color}m${line}\u001b[0m`;
  const rawPasses = passing.join("\n");
  const ghPasses = passing.map((line) => ghLine(line, 32)).join("\r\n");
  for (const log of [rawPasses, ghPasses]) {
    expect(failingTests(log)).toEqual([]);
    expect(firstFailingTest(log)).toBeNull();
  }
  for (const log of [`${rawPasses}\n${failure}`, `${ghPasses}\r\n${ghLine(failure, 31)}`]) {
    expect(failingTests(log)).toEqual(["real failure"]);
    expect(firstFailingTest(log)).toBe("real failure");
  }
});
test("the first real failure wins across reporter formats", () => {
  const tap = "not ok 2 - rejects expired token";
  const vitest = " FAIL  test/auth.test.ts > auth > rejects invalid signature";
  expect(firstFailingTest(`${tap}\n${vitest}`)).toBe("rejects expired token");
  expect(firstFailingTest(`${vitest}\n${tap}`)).toBe(
    "test/auth.test.ts > auth > rejects invalid signature",
  );
});
test("a passing-only TAP log has no failing test", () => {
  const tap = [
    "TAP version 13",
    "# Subtest: auth",
    "    ok 1 - accepts a valid token",
    "    ok 2 - rejects an expired token",
    "    1..2",
    "ok 1 - auth",
    "1..1",
    "# tests 2",
    "# pass 2",
    "# fail 0",
  ].join("\n");
  const ghLog = tap
    .split("\n")
    .map((line) => `Test job\tRun tests\t2026-11-09T05:00:00.0000000Z \x1b[32m${line}\x1b[0m`)
    .join("\r\n");
  for (const log of [tap, ghLog]) {
    expect(firstFailingTest(log)).toBeNull();
    expect(failingTests(log)).toEqual([]);
  }
});
test("successful TAP subtests with diagnostics before a failure are ignored", () => {
  const lines = [
    "TAP version 13",
    "# Subtest: loads default configuration",
    "ok 1 - loads default configuration",
    "  ---",
    "  duration_ms: 1.25",
    "  ...",
    "# Subtest: rejects malformed configuration",
    "ok 2 - rejects malformed configuration",
    "  ---",
    "  duration_ms: 0.5",
    "  ...",
    "# Subtest: preserves configuration on error",
    "not ok 3 - preserves configuration on error",
    "  ---",
    "  duration_ms: 2.1",
    "  failureType: 'testCodeFailure'",
    "  error: 'configuration changed unexpectedly'",
    "  code: 'ERR_ASSERTION'",
    "  ...",
    "1..3",
    "# tests 3",
    "# suites 0",
    "# pass 2",
    "# fail 1",
  ];
  const ghLog = lines
    .map((line) => `Tests\tRun\t2026-11-09T12:00:00.0000000Z \x1b[36m${line}\x1b[0m`)
    .join("\r\n");
  for (const log of [lines.join("\n"), ghLog]) {
    expect(firstFailingTest(log)).toBe("preserves configuration on error");
    expect(failingTests(log)).toEqual(["preserves configuration on error"]);
  }
});
for (const [reporter, output] of [
  [
    "vitest",
    [
      " ✓ test/auth.test.ts (2 tests) 4ms",
      " Test Files  1 passed (1)",
      "      Tests  2 passed (2)",
    ],
  ],
  ["vitest verbose", [" ✓ auth > accepts token 1ms", " ✓ auth > rejects expiry 2ms"]],
  [
    "node:test spec",
    ["✔ accepts token (1.2ms)", "✔ rejects expiry (2.1ms)", "ℹ pass 2", "ℹ fail 0"],
  ],
  [
    "nextest",
    [
      "     PASS [ 0.002s] auth tests::accepts",
      "     PASS [ 0.003s] auth tests::rejects_expiry",
      "  Summary [ 0.005s] 2 tests run: 2 passed, 0 skipped",
    ],
  ],
] as const) {
  test(`all-passing ${reporter} output has no failing test`, () => {
    const ghLog = output
      .map((line) => `Tests\tRun\t2026-11-09T05:00:00.0000000Z \x1b[32m${line}\x1b[0m`)
      .join("\r\n");
    for (const log of [output.join("\n"), ghLog]) {
      expect(firstFailingTest(log)).toBeNull();
      expect(failingTests(log)).toEqual([]);
    }
  });
}

for (const [reporter, output] of [
  [
    "TAP",
    [
      "TAP version 13",
      "# Subtest: unavailable feature",
      "ok 1 - unavailable feature # SKIP needs a tty",
      "1..1",
      "# tests 1",
      "# suites 0",
      "# pass 0",
      "# fail 0",
      "# cancelled 0",
      "# skipped 1",
      "# todo 0",
      "# duration_ms 1.2",
    ],
  ],
  [
    "spec",
    [
      "﹣ unavailable feature (1.2ms) # SKIP needs a tty",
      "ℹ tests 1",
      "ℹ suites 0",
      "ℹ pass 0",
      "ℹ fail 0",
      "ℹ cancelled 0",
      "ℹ skipped 1",
      "ℹ todo 0",
      "ℹ duration_ms 1.2",
    ],
  ],
] as const) {
  test(`node:test ${reporter} output with only a skipped test has no failing test`, () => {
    const ghLog = output
      .map((line) => `Tests\tRun\t2026-11-09T05:00:00.0000000Z \x1b[36m${line}\x1b[0m`)
      .join("\r\n");
    for (const log of [output.join("\n"), ghLog]) {
      expect(firstFailingTest(log)).toBeNull();
      expect(failingTests(log)).toEqual([]);
    }
  });
}

test("a lone TAP not ok line ending in # TODO reports no failures", () => {
  for (const log of [
    "not ok 1 - deferred assertion # TODO",
    "not ok 1 deferred assertion # TODO",
    "not ok 1 # TODO",
  ]) {
    expect(failingTests(log)).toEqual([]);
    expect(firstFailingTest(log)).toBeNull();
    expect(failingTests(`${log}\nnot ok 2 - real failure`)).toEqual(["real failure"]);
  }
});

test("a TAP not ok line marked SKIP is ignored before a real failure", () => {
  for (const skipped of [
    "not ok 1 - unavailable feature # SKIP",
    "not ok 1 unavailable feature # SKIP",
    "not ok 1 # SKIP",
  ]) {
    expect(firstFailingTest(skipped)).toBeNull();
    expect(failingTests(skipped)).toEqual([]);
    const lines = ["TAP version 13", skipped, "not ok 2 - real failure", "1..2"];
    const ghLog = lines
      .map((line) => `Tests\tRun\t2026-11-09T05:00:00.0000000Z \x1b[31m${line}\x1b[0m`)
      .join("\r\n");
    for (const log of [lines.join("\n"), ghLog]) {
      expect(firstFailingTest(log)).toBe("real failure");
      expect(failingTests(log)).toEqual(["real failure"]);
    }
  }
});
test("non-test failures and passing summaries remain unknown", () => {
  for (const log of [
    "FAIL test/a.test.ts\nError: cannot import",
    "Tests 1 failed | 2 passed",
    "error: linker failed",
    "ok 1 - passing",
  ])
    expect(firstFailingTest(log)).toBeNull();
});
test("node:test expected TODO failures do not hide the first real failing test", () => {
  expect(
    firstFailingTest("✖ expected todo failure (1.205125ms) # TODO\n✖ real failure (330.601834ms)"),
  ).toBe("real failure");
  expect(
    firstFailingTest(
      "not ok 1 - expected # TODO\nnot ok 2 - skipped # SKIP\nnot ok 3 - real failure",
    ),
  ).toBe("real failure");
});
for (const [reporter, lines] of [
  [
    "TAP",
    [
      "not ok 1 - expected failure # TODO pending fix",
      "    not ok 2 - unavailable feature # SKIP needs a tty",
      "not ok 3 - another known gap # todo",
      "not ok 4 - another unavailable feature # skip",
      "not ok 5 - deferred check #\tToDo pending fix",
      "not ok 6 - unavailable fixture #\tSkIp needs a tty",
    ],
  ],
  [
    "spec",
    [
      "✖ expected failure (1.2ms) # TODO pending fix",
      "    ✖ unavailable feature (2ms) # SKIP needs a tty",
      "✗ another known gap (1ms) # todo",
      "✗ another unavailable feature (1ms) # skip",
      "✖ deferred check # ToDo pending fix",
      "✗ unavailable fixture # SkIp needs a tty",
    ],
  ],
] as const) {
  test(`node:test ${reporter} output with only TODO and SKIP failures has no real failure`, () => {
    const ghLog = lines
      .map((line) => {
        const colored = line.replace(/\b(?:TODO|SKIP)\b/i, "\x1b[33m$&\x1b[31m");
        return `Tests\tRun\t2026-11-09T05:00:00.0000000Z \x1b[31m${colored}\x1b[0m`;
      })
      .join("\r\n");
    for (const log of [lines.join("\n"), ghLog]) {
      expect(firstFailingTest(log)).toBeNull();
      expect(failingTests(log)).toEqual([]);
    }
  });
}

test("TAP TODO failure followed by a real failure reports the real failure", () => {
  const tap = [
    "TAP version 13",
    "# Subtest: known gap",
    "not ok 1 - known gap # TODO not implemented yet",
    "  ---",
    "  duration_ms: 0.768",
    "  failureType: 'testCodeFailure'",
    "  error: 'expected assertion failure'",
    "  code: 'ERR_ASSERTION'",
    "  ...",
    "    not ok 2 - nested known gap # todo",
    "ok 3 - passing",
    "# Subtest: real failure",
    "not ok 4 - real failure",
    "  ---",
    "  duration_ms: 0.153458",
    "  failureType: 'testCodeFailure'",
    "  error: 'unexpected assertion failure'",
    "  code: 'ERR_ASSERTION'",
    "  ...",
    "not ok 5 - later failure",
    "1..5",
    "# tests 5",
    "# pass 1",
    "# fail 2",
    "# todo 2",
  ].join("\n");
  expect(firstFailingTest(tap)).toBe("real failure");
  expect(failingTests(tap)).toEqual(["real failure", "later failure"]);
  // Same log as GitHub prints it: timestamp prefix, ANSI colour, CRLF.
  const ghLog = tap
    .split("\n")
    .map((line) => `Test job\tRun tests\t2026-11-09T05:00:00.0000000Z \x1b[31m${line}\x1b[0m`)
    .join("\r\n");
  expect(firstFailingTest(ghLog)).toBe("real failure");
  expect(failingTests(ghLog)).toEqual(["real failure", "later failure"]);
});

test("a real TAP failure followed by a TODO failure still reports the real failure", () => {
  const tap = [
    "TAP version 13",
    "ok 1 - passing",
    "not ok 2 - real failure",
    "not ok 3 - expected follow-up # TODO pending fix",
    "1..3",
  ].join("\n");
  for (const log of [
    tap,
    tap
      .split("\n")
      .map((line) => `Test job\tRun tests\t2026-11-09T05:00:00.0000000Z \x1b[31m${line}\x1b[0m`)
      .join("\r\n"),
  ]) {
    expect(failingTests(log)).toEqual(["real failure"]);
    expect(firstFailingTest(log)).toBe("real failure");
  }
});

test("TAP SKIP failure followed by a real failure reports the real failure", () => {
  const tap = [
    "TAP version 13",
    "not ok 1 - unavailable feature # SKIP needs a tty",
    "    not ok 2 - nested unavailable feature # skip only on CI",
    "ok 3 - passing",
    "not ok 4 - real failure",
    "not ok 5 - later failure",
  ].join("\n");
  expect(failingTests(tap)).toEqual(["real failure", "later failure"]);
  expect(firstFailingTest(tap)).toBe("real failure");
  // Same log as GitHub prints it: timestamp prefix, ANSI colour, CRLF.
  const ghLog = tap
    .split("\n")
    .map((line) => `Test job\tRun tests\t2026-11-09T05:00:00.0000000Z \x1b[31m${line}\x1b[0m`)
    .join("\r\n");
  expect(failingTests(ghLog)).toEqual(["real failure", "later failure"]);
  expect(firstFailingTest(ghLog)).toBe("real failure");
});

test("a ✖ failure marked TODO is excluded from reported failures", () => {
  const ts = "Tests\tRun\t2026-11-09T05:00:00.0000000Z ";
  // Only TODO-marked failures: nothing to report.
  expect(firstFailingTest("✖ known broken (1.2ms) # TODO")).toBeNull();
  // GitHub log timestamp and ANSI colour do not defeat the marker.
  expect(firstFailingTest(`${ts}\u001b[31m✖ known broken (1ms) # TODO\u001b[39m`)).toBeNull();
  expect(firstFailingTest(`${ts}✗ known broken # TODO\n${ts}✖ real failure (2ms)`)).toBe(
    "real failure",
  );
  // The marker only exempts its own line; a later unmarked ✖ still reports.
  expect(firstFailingTest("✖ a # TODO\n✖ b # TODO\n✖ c")).toBe("c");
});

test("a ✗ failure marked TODO is excluded from the full failure list", () => {
  const lines = [
    "✗ first failure (1ms)",
    "✗ known gap # TODO pending fix",
    "✗ later failure (2ms)",
  ];
  const ghLog = lines
    .map((line) => `Tests\tRun\t2026-11-09T05:00:00.0000000Z \u001b[31m${line}\u001b[0m`)
    .join("\r\n");
  for (const log of [lines.join("\n"), ghLog]) {
    expect(failingTests(log)).toEqual(["first failure", "later failure"]);
    expect(firstFailingTest(log)).toBe("first failure");
  }
  expect(failingTests("✗ known gap # TODO pending fix")).toEqual([]);
});

test("a ✗ TODO failure followed by a real ✗ failure reports the real failure", () => {
  const lines = ["✗ known gap (1ms) # TODO pending fix", "✗ real failure (2ms)"];
  const ghLog = lines
    .map((line) => `Tests\tRun\t2026-11-09T05:00:00.0000000Z \u001b[31m${line}\u001b[0m`)
    .join("\r\n");
  for (const log of [lines.join("\n"), ghLog]) {
    expect(firstFailingTest(log)).toBe("real failure");
    expect(failingTests(log)).toEqual(["real failure"]);
  }
});

test("a ✗ failure marked # SKIP is excluded while unmarked ✗ failures are reported", () => {
  const skipped = "✗ unavailable fixture (1ms) # SKIP";
  const log = `${skipped}\n✗ handles SKIP tokens (2ms)\n✗ later failure (3ms)`;

  expect(failingTests(skipped)).toEqual([]);
  expect(failingTests(log)).toEqual(["handles SKIP tokens", "later failure"]);
  expect(firstFailingTest(log)).toBe("handles SKIP tokens");
});

test("unmarked TAP failures are reported, including names that only resemble a directive", () => {
  expect(firstFailingTest("ok 1 - passing\nnot ok 2 - plain failure")).toBe("plain failure");
  expect(firstFailingTest("not ok 1 no dash failure")).toBe("no dash failure");
  expect(firstFailingTest("not ok 1 - handles #TODOS\nnot ok 2 - other")).toBe("handles #TODOS");
});

test("colored Vitest failure with CRLF line endings returns a clean name", () => {
  const red = (s: string) => `\x1b[31m${s}\x1b[39m`;
  const bold = (s: string) => `\x1b[1m${s}\x1b[22m`;
  const summary = [
    " \x1b[31m❯\x1b[39m test/a.test.ts (2 tests | 1 failed)",
    ` ${red(bold(" FAIL "))} test/a.test.ts > auth > rejects expiry`,
    red("AssertionError: private body"),
  ].join("\r\n");
  const name = firstFailingTest(summary);
  expect(name).toBe("test/a.test.ts > auth > rejects expiry");
  expect(name).not.toContain("\r");
  expect(name).not.toContain("\u001b");
  expect(failingTests(summary)).toEqual(["test/a.test.ts > auth > rejects expiry"]);

  // Verbose reporter: coloured cross, coloured duration, trailing CRLF.
  const verbose = `${red("×")} rejects expiry \x1b[2m12ms\x1b[22m\r\n${red("×")} later failure 1ms\r\n`;
  const verboseName = firstFailingTest(verbose);
  expect(verboseName).toBe("rejects expiry");
  expect(verboseName).not.toContain("\r");
  expect(verboseName).not.toContain("\u001b");
});

test("TODO in a failure name without a directive is reported", () => {
  for (const lines of [
    [
      "not ok 1 - known gap # TODO pending fix",
      "not ok 2 - handles TODO items",
      "not ok 3 - later failure",
    ],
    ["✖ known gap (1ms) # TODO pending fix", "✖ handles TODO items (2ms)", "✖ later failure (1ms)"],
  ]) {
    const ghLog = lines
      .map((line) => `Tests\tRun\t2026-11-09T05:00:00.0000000Z \u001b[31m${line}\u001b[0m`)
      .join("\r\n");
    for (const log of [lines.join("\n"), ghLog]) {
      expect(failingTests(log)).toEqual(["handles TODO items", "later failure"]);
      expect(firstFailingTest(log)).toBe("handles TODO items");
    }
  }
});

test("SKIP in a TAP failure description without a directive is reported", () => {
  const log = [
    "not ok 1 - unavailable feature # SKIP needs a tty",
    "not ok 2 - handles SKIP tokens",
    "not ok 3 - later failure",
  ].join("\n");

  expect(firstFailingTest(log)).toBe("handles SKIP tokens");
  expect(failingTests(log)).toEqual(["handles SKIP tokens", "later failure"]);
});

test("one SKIP-marked failure and one unmarked failure report only the unmarked one", () => {
  const ts = "Tests\tRun\t2026-11-09T05:00:00.0000000Z ";
  for (const [skipped, unmarked] of [
    ["not ok 1 - flaky on windows # SKIP no tty", "not ok 2 - real failure"],
    ["✖ flaky on windows (1ms) # SKIP", "✖ real failure (2ms)"],
  ] as const) {
    // Order must not matter: the skipped line never wins, before or after the real one.
    for (const log of [`${skipped}\n${unmarked}`, `${unmarked}\n${skipped}`]) {
      const expected = firstFailingTest(log);
      expect(expected).toBe("real failure");
      expect(failingTests(log)).toEqual(["real failure"]);
      const gh = log
        .split("\n")
        .map((line) => `${ts}\u001b[31m${line}\u001b[39m`)
        .join("\r\n");
      expect(firstFailingTest(gh)).toBe(expected);
      expect(failingTests(gh)).toEqual(["real failure"]);
    }
    // A lone SKIP-marked failure reports nothing.
    expect(firstFailingTest(skipped)).toBeNull();
    expect(failingTests(skipped)).toEqual([]);
  }
});

test("mixed multiline TAP keeps unmarked failures in order and drops TODO and SKIP lines", () => {
  const tap = [
    "TAP version 13",
    "# Subtest: auth",
    "    not ok 1 - rejects expiry",
    "      ---",
    "      error: 'not ok 99 - assertion body, not a failure'",
    "      ...",
    "    not ok 2 - known gap # TODO not implemented yet",
    "    ok 3 - passing",
    "    not ok 4 - flaky on windows # SKIP no tty",
    "    not ok 5 - rotates keys # todo",
    "    not ok 6 - handles #TODOS",
    "not ok 7 - auth suite",
    "ok 8 - other suite # SKIP",
    "not ok 9 - last failure",
    "1..9",
  ].join("\n");
  const expected = ["rejects expiry", "handles #TODOS", "auth suite", "last failure"];
  expect(failingTests(tap)).toEqual(expected);
  expect(firstFailingTest(tap)).toBe("rejects expiry");
  // Same log as GitHub prints it: timestamp prefix, ANSI colour, CRLF.
  const gh = tap
    .split("\n")
    .map((line) => `Test job\tRun tests\t2026-11-09T05:00:00.0000000Z \x1b[31m${line}\x1b[0m`)
    .join("\r\n");
  expect(failingTests(gh)).toEqual(expected);
  // Only marked failures: nothing to report.
  expect(failingTests("not ok 1 - a # TODO\nnot ok 2 - b # SKIP\n")).toEqual([]);
});

const job = (id: number, conclusion = "failure") => ({ id, name: `Tests ${id}`, conclusion });
const client: GhRunner = async (args, signal) => {
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(signal.aborted).toBe(false);
  if (args[0] === "api" && !args[1]?.includes("/jobs?")) return '{"default_branch":"release/main"}';
  if (args[1] === "list") {
    expect(args).toEqual([
      "run",
      "list",
      "--repo",
      expect.any(String),
      "--workflow",
      "CI",
      "--all",
      "--branch",
      "release/main",
      "--event",
      expect.stringMatching(/^(schedule|push)$/),
      "--status",
      "completed",
      "--limit",
      "1",
      "--json",
      "databaseId,conclusion",
    ]);
    return '[{"databaseId":42,"conclusion":"failure"}]';
  }
  if (args[0] === "api") {
    expect(args.slice(2)).toEqual(["--paginate", "--slurp"]);
    expect(args[1]).toEndWith("/actions/runs/42/jobs?filter=latest&per_page=100");
    return JSON.stringify([
      { total_count: 3, jobs: [job(1), job(2, "success")] },
      { total_count: 3, jobs: [job(3)] },
    ]);
  }
  expect(args).toEqual([
    "run",
    "view",
    "42",
    "--repo",
    expect.any(String),
    "--job",
    expect.stringMatching(/^(1|3)$/),
    "--log",
  ]);
  return fixtures[0]![1]!;
};

test("lists both latest completed CI events for all seven default branches and paginates failed jobs", async () => {
  const report = await collectFleetReds(client, 0);
  expect(report.generatedAt).toBe("1970-01-01T00:00:00.000Z");
  expect(report.repos.map((r) => r.repo)).toEqual(DOCTOR_REPOS);
  for (const repo of report.repos) {
    expect(repo.status).toBe("ok");
    expect(repo.runs?.map((run) => run.event)).toEqual(["schedule", "push"]);
    expect(repo.runs?.[0]).toMatchObject({
      runId: 42,
      conclusion: "failure",
      jobs: [
        { name: "Tests 1", firstFailingTest: fixtures[0]![2], logStatus: "parsed" },
        { name: "Tests 3", firstFailingTest: fixtures[0]![2], logStatus: "parsed" },
      ],
    });
  }
});
test("reports real TAP failures without reporting TODO failures", async () => {
  const report = await collectFleetReds(async (args, signal) => {
    if (!args.includes("--job")) return client(args, signal);
    const todo =
      "Test job\tRun tests\t2026-10-30T12:00:00.1234567Z not ok 1 - expected failure # TODO pending fix";
    return args.includes("1") ? todo : `${todo}\nnot ok 2 - actual failure`;
  });
  for (const repo of report.repos) {
    for (const run of repo.runs ?? []) {
      expect(run.jobs).toEqual([
        { name: "Tests 1", firstFailingTest: null, logStatus: "unrecognized" },
        { name: "Tests 3", firstFailingTest: "actual failure", logStatus: "parsed" },
      ]);
    }
  }
});
test("reports real TAP failures without reporting SKIP failures", async () => {
  const skipped =
    "Test job\tRun tests\t2026-10-30T12:00:00.1234567Z not ok 1 - needs a tty # SKIP no tty";
  const report = await collectFleetReds(async (args, signal) => {
    if (!args.includes("--job")) return client(args, signal);
    return args.includes("1") ? skipped : `${skipped}\nnot ok 2 - actual failure`;
  });
  expect(report.repos).toHaveLength(DOCTOR_REPOS.length);
  for (const repo of report.repos) {
    expect(repo.runs).toHaveLength(2);
    for (const run of repo.runs ?? []) {
      expect(run.jobs).toEqual([
        { name: "Tests 1", firstFailingTest: null, logStatus: "unrecognized" },
        { name: "Tests 3", firstFailingTest: "actual failure", logStatus: "parsed" },
      ]);
    }
  }
});

test("a failing TAP line marked # SKIP is excluded from the reported failures list", async () => {
  const tap = [
    "TAP version 13",
    "not ok 1 - needs a tty # SKIP no tty",
    "not ok 2 - actual failure",
    "not ok 3 - later failure",
  ].join("\n");
  const report = await collectFleetReds(async (args, signal) =>
    args.includes("--job") ? tap : client(args, signal),
  );
  for (const repo of report.repos) {
    expect(repo.runs).toHaveLength(2);
    for (const run of repo.runs ?? []) {
      expect(run.jobs).toEqual([
        { name: "Tests 1", firstFailingTest: "actual failure", logStatus: "parsed" },
        { name: "Tests 3", firstFailingTest: "actual failure", logStatus: "parsed" },
      ]);
    }
  }
});
test("a complete TAP log containing only TODO and SKIP failures identifies no failing test", async () => {
  const lines = [
    "TAP version 13",
    "# Subtest: deferred assertion",
    "not ok 1 - deferred assertion # TODO pending fix",
    "  ---",
    "  error: 'expected assertion failure'",
    "  ...",
    "# Subtest: unavailable fixture",
    "not ok 2 - unavailable fixture # SKIP needs a tty",
    "1..2",
    "# tests 2",
    "# pass 0",
    "# fail 0",
    "# cancelled 0",
    "# skipped 1",
    "# todo 1",
  ];
  const tap = lines.join("\n");
  const ghLog = lines
    .map((line) => `Tests\tRun\t2026-11-09T05:00:00.0000000Z \x1b[31m${line}\x1b[0m`)
    .join("\r\n");
  for (const log of [tap, ghLog]) {
    expect(failingTests(log)).toEqual([]);
    expect(firstFailingTest(log)).toBeNull();
  }

  const report = await collectFleetReds(async (args, signal) => {
    if (!args.includes("--job")) return client(args, signal);
    return args.includes("1") ? tap : ghLog;
  });
  expect(report.repos).toHaveLength(DOCTOR_REPOS.length);
  for (const repo of report.repos) {
    expect(repo.runs).toHaveLength(2);
    for (const run of repo.runs ?? []) {
      expect(run.jobs).toEqual([
        { name: "Tests 1", firstFailingTest: null, logStatus: "unrecognized" },
        { name: "Tests 3", firstFailingTest: null, logStatus: "unrecognized" },
      ]);
    }
  }
});
test("reports an unmarked spec failure without reporting a SKIP failure", async () => {
  const skipped = "✖ needs a tty (1ms) # SKIP";
  const report = await collectFleetReds(async (args, signal) => {
    if (!args.includes("--job")) return client(args, signal);
    return args.includes("1") ? skipped : `${skipped}\n✖ actual failure (2ms)`;
  });
  for (const repo of report.repos) {
    expect(repo.runs).toHaveLength(2);
    for (const run of repo.runs ?? []) {
      expect(run.jobs).toEqual([
        { name: "Tests 1", firstFailingTest: null, logStatus: "unrecognized" },
        { name: "Tests 3", firstFailingTest: "actual failure", logStatus: "parsed" },
      ]);
    }
  }
});
test("empty job output retains failed jobs without identifying a failing test", async () => {
  const report = await collectFleetReds(async (args, signal) =>
    args.includes("--job") ? "" : client(args, signal),
  );
  for (const repo of report.repos) {
    for (const run of repo.runs ?? []) {
      expect(run.jobs).toEqual([
        { name: "Tests 1", firstFailingTest: null, logStatus: "unrecognized" },
        { name: "Tests 3", firstFailingTest: null, logStatus: "unrecognized" },
      ]);
    }
  }
});
test("empty job output after a parsed failure has no failing test of its own", async () => {
  const report = await collectFleetReds(async (args, signal) => {
    if (!args.includes("--job")) return client(args, signal);
    return args.includes("1") ? "not ok 1 - actual failure" : "";
  });
  expect(report.repos).toHaveLength(DOCTOR_REPOS.length);
  for (const repo of report.repos) {
    expect(repo.status).toBe("ok");
    expect(repo.runs).toHaveLength(2);
    for (const run of repo.runs ?? []) {
      expect(run.status).toBe("ok");
      expect(run.jobs).toEqual([
        { name: "Tests 1", firstFailingTest: "actual failure", logStatus: "parsed" },
        { name: "Tests 3", firstFailingTest: null, logStatus: "unrecognized" },
      ]);
    }
  }
});
test("newer green and absent completed runs never fetch historical failures or logs", async () => {
  const report = await collectFleetReds(async (args, signal) =>
    args[1] === "list"
      ? args.includes("push")
        ? "[]"
        : '[{"databaseId":43,"conclusion":"success"}]'
      : client(args, signal),
  );
  expect(report.repos[0]?.runs?.map((run) => [run.status, run.jobs])).toEqual([
    ["ok", []],
    ["no-runs", []],
  ]);
});
test("isolates missing metadata, event failures and expired logs without echoing errors", async () => {
  const report = await collectFleetReds(async (args, signal) => {
    if (args[1] === "repos/ashlrai/phantom") throw new Error("private stderr");
    if (args.includes("push")) return "null";
    if (args.includes("--job")) throw new Error("private stderr");
    return client(args, signal);
  });
  expect(report.repos[0]?.runs?.[0]).toMatchObject({
    status: "partial",
    jobs: [
      { name: "Tests 1", firstFailingTest: null, logStatus: "unavailable" },
      { name: "Tests 3", firstFailingTest: null, logStatus: "unavailable" },
    ],
  });
  expect(report.repos[0]?.runs?.[1]?.status).toBe("unavailable");
  expect(report.repos[1]).toMatchObject({ status: "unavailable", runs: null });
  expect(JSON.stringify(report)).not.toContain("private stderr");
});
test("malformed or truncated job pages remain unavailable; unrecognized logs preserve failed jobs", async () => {
  for (const response of [
    "{}",
    "[]",
    '[{"total_count":2,"jobs":[]}]',
    '[{"total_count":1,"jobs":[{}]}]',
  ]) {
    const report = await collectFleetReds(async (args, signal) =>
      args[1]?.includes("/jobs?") ? response : client(args, signal),
    );
    expect(report.repos[0]?.runs?.[0]?.status).toBe("unavailable");
  }
  const report = await collectFleetReds(async (args, signal) =>
    args.includes("--job") ? "build failed" : client(args, signal),
  );
  expect(report.repos[0]?.runs?.[0]?.jobs?.[0]).toEqual({
    name: "Tests 1",
    firstFailingTest: null,
    logStatus: "unrecognized",
  });
});
test("malformed later jobs do not expose a partial job list as a complete result", async () => {
  const report = await collectFleetReds(async (args, signal) =>
    args[1]?.includes("/jobs?")
      ? JSON.stringify([{ total_count: 2, jobs: [job(1), { id: 2 }] }])
      : client(args, signal),
  );
  expect(report.repos[0]?.runs?.[0]).toMatchObject({ status: "unavailable", jobs: null });
});
test("invalid run metadata is unknown, and infrastructure failures can have no job logs", async () => {
  for (const response of [
    "null",
    "{}",
    '[{"databaseId":0,"conclusion":"failure"}]',
    '[{"databaseId":42,"conclusion":"unexpected"}]',
  ]) {
    const report = await collectFleetReds(async (args, signal) =>
      args[1] === "list" ? response : client(args, signal),
    );
    expect(report.repos[0]?.runs?.[0]).toMatchObject({ status: "unavailable", jobs: null });
  }
  const report = await collectFleetReds(async (args, signal) =>
    args[1]?.includes("/jobs?") ? '[{"total_count":0,"jobs":[]}]' : client(args, signal),
  );
  expect(report.repos[0]?.runs?.[0]).toMatchObject({
    status: "partial",
    conclusion: "failure",
    jobs: [],
  });
});

// The Locus stand-in is a shell script. Windows PATH lookup will not run it.
test.skipIf(process.platform === "win32")(
  "CLI uses Locus, emits one JSON document by default and registers help and completions",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "fleet-reds-"));
    try {
      await writeFile(
        join(home, "locus"),
        `#!/bin/sh\n[ "$1 $2 $3" = "exec -- gh" ] || exit 2\ncase "$4 $5" in\n"api "*) echo '{"default_branch":"main"}' ;;\n"run list") echo '[]' ;;\n*) exit 3 ;;\nesac\n`,
        { mode: 0o755 },
      );
      const cli = async (...args: string[]) => {
        const child = Bun.spawn([process.execPath, "packages/cli/src/index.ts", ...args], {
          env: { HOME: home, PATH: home, STACK_NO_UPDATE_CHECK: "1", STACK_TELEMETRY: "0" },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        expect(await child.exited).toBe(0);
        expect(stderr).toBe("");
        return stdout;
      };
      for (const args of [[], ["--json"]]) {
        const report = JSON.parse(await cli("fleet-reds", ...args));
        expect(report.schemaVersion).toBe(1);
        expect(report.repos).toHaveLength(7);
        expect(report.repos.every((r: { status: string }) => r.status === "ok")).toBe(true);
      }
      expect(await cli("fleet-reds", "--help")).toContain("--json");
      expect(await cli("--help")).toContain("fleet-reds");
      for (const shell of ["bash", "zsh", "fish"])
        expect(await cli("completion", shell)).toContain("fleet-reds");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
  30000,
); // Seven CLI subprocesses include root help, which loads every command.

test("an unmarked TAP failure in a job log is included in the reported failures", async () => {
  const tap = [
    "TAP version 13",
    "ok 1 - setup",
    "not ok 2 - expected failure # TODO",
    "ok 3 - handles a passing assertion",
    "not ok 4 - flaky # SKIP",
    "not ok 5 - handles TODO items",
  ].join("\n");
  const report = await collectFleetReds(async (args, signal) =>
    args.includes("--job") ? tap : client(args, signal),
  );
  expect(report.repos[0]?.runs?.[0]?.jobs).toEqual([
    { name: "Tests 1", firstFailingTest: "handles TODO items", logStatus: "parsed" },
    { name: "Tests 3", firstFailingTest: "handles TODO items", logStatus: "parsed" },
  ]);
});
