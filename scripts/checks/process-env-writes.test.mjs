import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareCounts } from './ratchet.mjs';
import { countEnvWrites, envWrites, formatReport, isCheckedFile, NON_VITEST_SUITES } from './process-env-writes.mjs';

const FILE = 'packages/agent-core-v2/test/app/bootstrap/paths.test.ts';

function countIn(text, file = FILE) {
  return countEnvWrites([{ file, text }]);
}

function reportFor(baseline, text) {
  return formatReport(compareCounts(baseline, countIn(text)), () => text).join('\n');
}

await test('isCheckedFile looks at Vitest test sources and skips suites that run elsewhere', () => {
  assert.equal(isCheckedFile(FILE), true);
  assert.equal(isCheckedFile('apps/kimi-code/test/tui/helpers/env.ts'), true);
  assert.equal(isCheckedFile('apps/desktop/src/renderer/api/config.test.ts'), true);
  assert.equal(isCheckedFile('packages/testkit/test/fixtures.test.ts'), true);
  assert.equal(isCheckedFile('packages/testkit/src/vitest/index.ts'), false);
  assert.equal(isCheckedFile('packages/kap-server/src/server.ts'), false);
  assert.equal(isCheckedFile('packages/klient/node_modules/x/test/a.test.ts'), false);
  for (const suite of NON_VITEST_SUITES.keys()) {
    assert.equal(isCheckedFile(suite.endsWith('/') ? `${suite}test/a.test.ts` : suite), false, suite);
  }
});

await test('every way of writing process.env directly counts', () => {
  const writes = envWrites(
    [
      "process.env.KIMI_CODE_HOME = home;",
      "process.env['KIMI_CODE_HOME'] = home;",
      'process.env[key] = value;',
      'process.env[keys[0]] = value;',
      "process.env.PATH += ':/bin';",
      "process.env['TERM'] ??= 'xterm';",
      "process.env.DEBUG ||= '1';",
      "process.env.DEBUG &&= '';",
      'delete process.env.KIMI_CODE_HOME;',
      "delete process.env['KIMI_CODE_HOME'];",
      'process.env = { ...originalEnv };',
      "Object.assign(process.env, { KIMI_CODE_HOME: home });",
      "Reflect.set(process.env, 'KIMI_CODE_HOME', home);",
      "Reflect.deleteProperty(process.env, 'KIMI_CODE_HOME');",
      "Object.defineProperty(process.env, 'KIMI_CODE_HOME', { value: home });",
      "globalThis.process.env.KIMI_CODE_HOME = home;",
    ].join('\n'),
  );
  assert.deepEqual(
    writes.map((write) => write.line),
    Array.from({ length: 16 }, (_, index) => index + 1),
  );
  assert.equal(writes[10].kind, 'replaces process.env');
});

await test('reads, copies, comparisons and vi.stubEnv do not count', () => {
  assert.deepEqual(
    countIn(
      [
        "vi.stubEnv('KIMI_CODE_HOME', home);",
        "vi.stubEnv('KIMI_CODE_HOME', undefined);",
        "const home = process.env['KIMI_CODE_HOME'];",
        "if (process.env.CI === 'true') skip();",
        "expect(process.env['KIMI_CODE_HOME']).toBe(home);",
        "const changed = process.env.TERM !== 'dumb' && process.env.TERM == 'xterm';",
        "spawn('node', [], { env: { ...process.env, KIMI_CODE_HOME: home } });",
        'const env = Object.assign({}, process.env);',
        "const restore = isolateProcessEnv({ set: { KIMI_CODE_HOME: home } });",
      ].join('\n'),
    ),
    {},
  );
});

await test('a file whose writes are frozen passes, and one more write fails with the location and vi.stubEnv', () => {
  const frozen = ["process.env['KIMI_CODE_HOME'] = home;", "delete process.env['KIMI_CODE_HOME'];"].join('\n');
  const baseline = { 'process-env-write': { [FILE]: 2 } };
  assert.equal(reportFor(baseline, frozen), '');
  const report = reportFor(baseline, `${frozen}\nprocess.env.KIMI_DEBUG = '1';`);
  assert.match(report, /new code in Vitest tests writes process\.env directly/);
  assert.match(report, /paths\.test\.ts: 2 → 3 direct writes/);
  assert.match(report, /paths\.test\.ts:3 {2}process\.env\.KIMI_DEBUG = '1';/);
  assert.match(report, /vi\.stubEnv\('NAME', 'value'\)/);
  assert.match(report, /--update --allow-increase/);
});

await test('a new test file that writes process.env fails even with an empty baseline, and vi.stubEnv in its place passes', () => {
  const file = 'apps/kimi-code/test/new-feature.test.ts';
  const direct = formatReport(compareCounts({}, countIn("process.env = { ...saved };", file)), () => 'process.env = { ...saved };').join('\n');
  assert.match(direct, /new-feature\.test\.ts: 0 → 1 direct writes/);
  assert.match(direct, /\(replaces process\.env\)/);
  assert.deepEqual(compareCounts({}, countIn("vi.stubEnv('KIMI_DEBUG', '1');", file)), []);
});

await test('a write moved to vi.stubEnv asks to lower the baseline', () => {
  const baseline = { 'process-env-write': { [FILE]: 2 } };
  const report = reportFor(baseline, "process.env['KIMI_CODE_HOME'] = home;\nvi.stubEnv('KIMI_DEBUG', '1');");
  assert.match(report, /allows more direct writes than the tests have/);
  assert.match(report, /paths\.test\.ts: 2 → 1/);
});
