import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Windows pipes to a child are asynchronous, so a failing `node --test` run can
// exit before its TAP stream is flushed and CI only sees a truncated log. Send
// the report to a file instead and surface it whole on failure.
test('MCP registry readiness and publication regression tests', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stack-mcp-gate-'));
  const report = join(dir, 'report.tap');
  try {
    const run = spawnSync(
      'node',
      [
        '--test',
        '--test-reporter=tap',
        `--test-reporter-destination=${report}`,
        'scripts/mcp-registry-gate.node-tests.mjs',
      ],
      { encoding: 'utf8', timeout: 120_000 },
    );
    let tap = '';
    try {
      tap = readFileSync(report, 'utf8');
    } catch {}
    const failures = tap.split('\n').filter((line) => /^\s*not ok /.test(line));
    expect(
      run.status,
      `${run.error ?? ''}\n${failures.join('\n')}\n${tap}\n${run.stdout}${run.stderr}`,
    ).toBe(0);
    expect(tap).toMatch(/^# fail 0$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
