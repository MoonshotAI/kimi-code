import assert from 'node:assert/strict';
import { test } from 'node:test';

import { envWrites, findEnvWrites, formatReport, isCheckedFile, main, NON_VITEST_SUITES } from './process-env-writes.mjs';

const FILE = 'packages/agent-core-v2/test/app/bootstrap/paths.test.ts';

function reportFor(text, file = FILE) {
  return formatReport(findEnvWrites([{ file, text }])).join('\n');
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
  assert.equal(
    reportFor(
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
    '',
  );
});

await test('any direct write in a Vitest test fails with its location and vi.stubEnv in its place', () => {
  const report = reportFor(["vi.stubEnv('KIMI_DEBUG', '1');", "process.env['KIMI_CODE_HOME'] = home;", "delete process.env['KIMI_CODE_HOME'];"].join('\n'));
  assert.match(report, /2 direct process\.env writes in Vitest tests/);
  assert.match(report, /paths\.test\.ts:2 {2}process\.env\['KIMI_CODE_HOME'\] = home;/);
  assert.match(report, /paths\.test\.ts:3 {2}delete process\.env\['KIMI_CODE_HOME'\];/);
  assert.match(report, /vi\.stubEnv\('NAME', 'value'\)/);
  assert.doesNotMatch(report, /--update|baseline/);
});

await test('replacing process.env is named in the report, and files outside the Vitest suites are not read', () => {
  const report = reportFor('process.env = { ...saved };', 'apps/kimi-code/test/new-feature.test.ts');
  assert.match(report, /1 direct process\.env write in Vitest tests/);
  assert.match(report, /new-feature\.test\.ts:1 {2}process\.env = \{ \.\.\.saved \}; {2}\(replaces process\.env\)/);
  assert.equal(reportFor("process.env['KIMI_CODE_HOME'] = home;", 'packages/pi-tui/test/a.test.ts'), '');
  assert.equal(reportFor("process.env['KIMI_CODE_HOME'] = home;", 'packages/kap-server/src/start.ts'), '');
});

await test('the check takes no arguments, so there is no baseline to raise', () => {
  assert.equal(main(['--update']), 2);
  assert.equal(main(['--update', '--allow-increase']), 2);
});
