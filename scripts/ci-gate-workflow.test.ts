import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ci = readFileSync(join(import.meta.dir, "../.github/workflows/ci.yml"), "utf8");
const jobs = ci.split(/^jobs:\n/m)[1] ?? "";
const blocks = jobs.split(/\n(?=  [a-z0-9-]+:\n)/);

function job(id: string): string {
  const block = blocks.find((b) => b.startsWith(`  ${id}:\n`) || b.startsWith(`${id}:\n`));
  expect(block, id).toBeDefined();
  return block ?? "";
}

test("CI Gate is required on every pull request and in merge_group", () => {
  expect(ci).toMatch(/^on:\n(?:  .*\n)*?  pull_request:\n/m);
  expect(ci).toMatch(/^  push:\n    branches: \[main\]\n/m);
  expect(ci).toMatch(/^  merge_group:\n/m);
  expect(ci).toMatch(/^ {2}workflow_dispatch:\n/m);
  expect(ci).not.toMatch(/^ {2}paths:/m);
  expect(ci).not.toMatch(/paths-ignore:/);
  expect(ci).not.toMatch(/pull_request_target|workflow_run|id-token:|secrets\./);
  const gate = job("gate");
  expect(gate).toMatch(/name: CI Gate\n/);
  expect(gate).toMatch(/if: always\(\)\n/);
  expect(gate).toMatch(/needs: \[fast, secret-scan, test, site, lint, secret-shape\]/);
  expect(gate).toMatch(/permissions: \{\}/);
});

test("every action is pinned and every checkout drops credentials", () => {
  const uses = [...ci.matchAll(/^ {6,}uses: (\S+)/gm)].map((m) => m[1] ?? "");
  expect(uses.length).toBeGreaterThan(0);
  for (const use of uses) {
    expect(use, use).toMatch(/@[0-9a-f]{40}$/);
  }
  const checkouts = ci.split("actions/checkout@").length - 1;
  const dropped = ci.split("persist-credentials: false").length - 1;
  expect(dropped).toBe(checkouts);
});

test("fork pull requests cannot fail on a cache write", () => {
  const fast = job("fast");
  expect(fast).not.toMatch(/uses: actions\/cache@/);
  expect(fast).toMatch(/uses: actions\/cache\/restore@/);
  expect(fast).toMatch(/uses: actions\/cache\/save@/);
  expect(fast).toMatch(/continue-on-error: true/);
  expect(fast).toMatch(/github\.event_name != 'pull_request'/);
  expect(fast).toMatch(/head\.repo\.full_name == github\.repository/);
  expect(fast).toMatch(
    /no-cache: "\$\{\{ github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.full_name != github\.repository \}\}"/,
  );
  for (const block of blocks) {
    if (!/uses: actions\/cache@/.test(block) && !/uses: actions\/cache\/restore@/.test(block)) continue;
    // Full-suite jobs with a writable cache never run on pull requests, and not on a merge queue ref dispatch.
    if (/^  (test|site|lint):\n/m.test(block)) {
      expect(block).toMatch(/if: github\.event_name == 'schedule' \|\| \(github\.event_name == 'workflow_dispatch' && !startsWith\(github\.ref, 'refs\/heads\/gh-readonly-queue\/main\/pr-'\)\)/);
    }
  }
});

test("secret scans and Tier-1 tests still run on pull requests", () => {
  for (const id of ["fast", "secret-scan", "secret-shape"]) {
    const block = job(id);
    expect(block).not.toMatch(/\n    if:/);
    expect(block).not.toMatch(/paths:/);
  }
  const fast = job("fast");
  expect(fast).toContain("bun test packages/core/src/__tests__/security.test.ts packages/core/src/__tests__/secret-redaction.test.ts");
  expect(fast).toContain("bun run check:crypto");
  const shape = job("secret-shape");
  expect(shape).toContain("scrub.pl --check --allow-fixtures");
  expect(shape).toContain('git fetch --no-tags origin "${BASE_SHA}"');
  expect(shape).toContain('git diff --no-color --no-ext-diff --no-textconv --text "${base}"');
  const scan = job("secret-scan");
  expect(scan).toContain('git fetch --no-tags origin "$base"');
  expect(scan).not.toMatch(/\n\s+ref:/);
  expect(shape).not.toMatch(/\n\s+ref:/);
  expect(ci).not.toMatch(/contents: write|pull-requests:|id-token:/);
});

test("secret scan does not fall back to HEAD~1 on pull_request or merge_group", () => {
  const scan = job("secret-scan");
  const script = scan.slice(scan.indexOf("run: |"));
  expect(script).toContain('pull_request) base="$PR_BASE"');
  expect(script).toContain('merge_group) base="$MG_BASE"');
  expect(script).toContain('push)');
  expect(script).toContain('base="$PUSH_BEFORE"');
  expect(script).toContain('schedule) base="${HEAD_SHA}~1"');
  expect(script).toContain('base="$(node scripts/ci-dispatch-base.mjs)"');
  expect(script).toContain('case "$base" in "") base="${HEAD_SHA}~1" ;; esac');
  expect(script.split("HEAD_SHA}~1").length - 1).toBe(2);
  expect(script).not.toMatch(/then base="\$\{HEAD_SHA\}~1"/);
  expect(script).not.toContain("fetch_if_missing");
  expect(script).toMatch(/\[\[ "\$base" =~ \^\[0-9a-f\]\{40\}\$ \]\] && ! git cat-file -e "\$\{base\}\^\{commit\}"/);
  expect(script).toContain('git fetch --no-tags origin "$base" || true');
  expect(script).toMatch(/if \[ -z "\$base" \] \|\| ! git cat-file -e "\$\{base\}\^\{commit\}"/);
  expect(script).toContain("refusing to scan a shorter range");
  expect(script).toContain("exit 1");
  const shape = job("secret-shape");
  expect(shape).toContain("5aa902abedbb3bf7fa8d893b93969e247c82ff62ac26cd082215caabfb740265");
  expect(shape).toContain("scrub.pl --check --allow-fixtures");
  expect(shape).toContain('dispatch_base="$(node scripts/ci-dispatch-base.mjs)"');
  expect(shape).toContain("REF_NAME_FULL: ${{ github.ref }}");
  expect(scan).toContain("REF_NAME_FULL: ${{ github.ref }}");
});

test("OS gates report beside CI Gate and do not join its needs", () => {
  expect(job("gate")).toMatch(/needs: \[fast, secret-scan, test, site, lint, secret-shape\]/);
  for (const [id, name] of [
    ["gate-linux", "Gate (linux)"],
    ["gate-windows", "Gate (windows)"],
    ["gate-macos", "Gate (macos)"],
    ["install-smoke-linux", "install smoke (linux)"],
    ["install-smoke-windows", "install smoke (windows)"],
    ["install-smoke-macos", "install smoke (macos)"],
  ] as const) {
    const block = job(id);
    expect(block).toContain(`name: ${name}\n`);
  }
  for (const id of ["gate-linux", "gate-windows", "gate-macos"]) {
    const block = job(id);
    expect(block).toMatch(/if: always\(\)\n/);
    expect(block).toMatch(/runs-on: ubuntu-latest\n/);
    expect(block).toContain("node scripts/ci-os-gate.mjs");
  }
  expect(job("gate-linux")).toContain(
    "needs: [classify, fast, secret-scan, secret-shape, install-smoke-linux]",
  );
  expect(job("install-smoke-linux")).toContain("needs: classify");
  expect(job("install-smoke-linux")).toContain("needs.classify.outputs.run_os == 'true'");
  expect(job("gate-windows")).toContain("needs: [classify, os-windows, install-smoke-windows]");
  expect(job("install-smoke-windows")).toContain("run_windows_install == 'true'");
  expect(job("os-windows")).toContain("timeout-minutes: 13");
  expect(job("install-smoke-windows")).toContain("timeout-minutes: 3");
  expect(job("os-windows")).toContain("run_foreign_os == 'true'");
  expect(job("os-macos")).toContain("run_foreign_os == 'true'");
  expect(job("install-smoke-macos")).toContain("run_foreign_os == 'true'");
  expect(job("gate-macos")).toContain("needs: [classify, os-macos, install-smoke-macos]");
  expect(job("os-windows")).toContain("runs-on: windows-latest");
  expect(job("os-macos")).toContain("runs-on: macos-latest");
  expect(job("classify")).toContain("node scripts/ci-os-scope.mjs");
  expect(job("install-smoke-linux")).toContain("bun scripts/ci-install-smoke.mjs release");
  expect(ci).not.toMatch(/pull_request_target|workflow_run|id-token:|secrets\./);
});

test("both Bun versions run every tracked Bun test in exactly one Linux shard", () => {
  const linux = job("test");
  expect(linux).toContain("name: Test + smoke (Bun ${{ matrix.bun }}, ${{ matrix.shard }})");
  expect(linux).toContain("run: bun test ${{ matrix.paths }}");
  expect(linux).toContain("if: matrix.smoke == 'true'");
  const rows = [...linux.matchAll(/^ {10}- bun: ("1\.2\.0"|latest)\n {12}shard: (\S+)\n {12}paths: (.+)\n {12}smoke: "(true|false)"/gm)];
  expect(rows).toHaveLength(4);

  const tracked = spawnSync("git", ["ls-files", "-z"], {
    cwd: join(import.meta.dir, ".."),
    encoding: "utf8",
  });
  expect(tracked.status).toBe(0);
  const tests = tracked.stdout.split("\0").filter((path) =>
    /[._](?:test|spec)\.[cm]?[jt]sx?$/.test(path) &&
    !path.split("/").some((part) => part.startsWith(".") || part === "node_modules")
  );
  expect(tests).toContain("test/cli-help-exit.test.ts");
  expect(tests).toContain("tests/changelog-parity.test.ts");

  for (const version of ['"1.2.0"', "latest"]) {
    const shards = rows.filter((row) => row[1] === version);
    expect(shards.map((row) => [row[2], row[4]])).toEqual([
      ["core-cli-mcp", "true"],
      ["site-repo", "false"],
    ]);
    for (const path of tests) {
      // Bun 1.2 treats these arguments as substring filters.
      const matches = shards.filter((row) =>
        row[3]?.split(" ").some((filter) => path.includes(filter))
      );
      expect(matches.length, `${version} ${path}`).toBe(1);
    }
  }
});

test("Windows runs both full-suite shards with one typecheck and one cache writer", () => {
  const windows = job("os-windows");
  expect(windows).toContain('shard: ["1/2", "2/2"]');
  expect(windows).toContain("fail-fast: false");
  expect(windows).toContain("run: bun test --only-failures --shard=${{ matrix.shard }}");
  expect(windows).toMatch(/if: matrix\.shard == '1\/2'\n {8}run: bunx tsc --noEmit -p tsconfig\.json/);
  const key = "bun-${{ runner.os }}-${{ runner.arch }}-1.4.4-${{ hashFiles('bun.lock', 'bun.lockb') }}";
  expect(windows.match(/^ {10}key: (.+)$/gm)).toEqual([`          key: ${key}`, `          key: ${key}`]);
  expect(windows).toContain("matrix.shard == '1/2' &&\n          steps.deps-cache.outputs.cache-hit != 'true'");
  expect(windows).not.toMatch(/npm-cache|packages\/(cli|mcp)\/dist/);
});

test("all install smoke jobs build the CLI from a scoped install and verify published releases", () => {
  for (const os of ["linux", "windows", "macos"]) {
    const smoke = job(`install-smoke-${os}`);
    expect(smoke).toContain("run: bun install --frozen-lockfile --filter '@ashlr/stack'");
    expect(smoke).not.toContain("uses: actions/cache");
    expect(smoke).toContain("run: bun scripts/ci-install-smoke.mjs commit");
    expect(smoke).toContain(
      "if: always() && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch')\n" +
      "        run: bun scripts/ci-install-smoke.mjs release",
    );
  }
});

test("daily Linux jobs share the workspace lockfile cache and install site dependencies once", () => {
  const lockfile = "hashFiles('bun.lock', 'bun.lockb')";
  for (const id of ["test", "site", "lint"]) {
    const keys = job(id).match(/^ {10}key: .+$/gm) ?? [];
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key).toContain(lockfile);
  }
  const site = job("site");
  expect(site.match(/bun install --frozen-lockfile/g)).toHaveLength(1);
  expect(site).toContain("run: bunx astro check");
  expect(site).toContain("run: bun run build");
});

test("no job condition keeps the bare gh-readonly-queue prefix", () => {
  expect(ci).not.toContain("startsWith(github.ref, 'refs/heads/gh-readonly-queue/')");
  expect(ci).not.toContain('${REF#refs/heads/gh-readonly-queue/}');
  for (const id of ["test", "site", "lint"]) {
    expect(job(id)).toContain("!startsWith(github.ref, 'refs/heads/gh-readonly-queue/main/pr-')");
  }
});

test("the full-suite jobs use event conditions at job level", () => {
  const condition = "    if: github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && !startsWith(github.ref, 'refs/heads/gh-readonly-queue/main/pr-'))";
  for (const id of ["test", "site", "lint"]) {
    const block = job(id);
    expect(block.split("\n")).toContain(condition);
    expect(block).not.toMatch(/github\.event\.pull_request|steps\.scope\.outputs/);
  }
});

// Run the real CI Gate script: the queue ref dispatch takes the fast path only for the exact ref.
test("CI Gate accepts only the exact queue ref on the fast path and fails closed otherwise", () => {
  const gate = job("gate");
  const body = gate.slice(gate.indexOf("        run: |\n") + "        run: |\n".length);
  const script = body.split("\n").map((line) => line.replace(/^ {10}/, "")).join("\n");
  const needs = (full: boolean) =>
    JSON.stringify(Object.fromEntries(["fast", "secret-scan", "secret-shape"].map((k) => [k, { result: "success" }]).concat(
      ["test", "site", "lint"].map((k) => [k, { result: full ? "success" : "skipped" }]),
    )));
  const run = (event: string, ref: string, full: boolean) =>
    spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, NEEDS: needs(full), EVENT: event, REF: ref } }).status;
  const good = "refs/heads/gh-readonly-queue/main/pr-9-" + "b".repeat(40);
  expect(run("workflow_dispatch", good, false)).toBe(0);
  for (const bad of [
    "refs/heads/gh-readonly-queue/x",
    "refs/heads/gh-readonly-queue/main/pr-9-zzz",
    "refs/heads/gh-readonly-queue/main/pr-0-" + "b".repeat(40),
    "refs/heads/gh-readonly-queue/master/pr-9-" + "b".repeat(40),
    "refs/heads/feature/x",
  ]) {
    expect(run("workflow_dispatch", bad, false), bad).toBe(1);
  }
  expect(run("workflow_dispatch", "refs/heads/feature/x", true)).toBe(0);
  expect(run("schedule", "refs/heads/main", false)).toBe(1);
});
