import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { kimiCliCommand, kimiCliEnv, kimiServiceStubs, TestProcess, TIMEOUTS, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

test('kimi -p answers without loading the native clipboard', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(say('Printed.'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const record = join(testHome.root, 'loads.json');
  const recorder = new URL('../../scripts/record-module-loads.mjs', import.meta.url);
  const command = kimiCliCommand();
  const cli = TestProcess.start({
    label: 'kimi -p startup',
    command: { ...command, imports: [...(command.imports ?? []), recorder.href] },
    args: ['-p', 'Print a reply.'],
    cwd: testHome.workspace,
    env: kimiCliEnv(testHome, { KIMI_CODE_SMOKE_LOADS_FILE: record, DISPLAY: ':0', TERMUX_VERSION: undefined }),
    logDir: testHome.root,
    fetchStubs: kimiServiceStubs(),
  });
  onTestFinished(async () => { await cli.forceKill(); });

  expect((await cli.closed).code, cli.stderrTail()).toBe(0);
  expect(await cli.networkViolations()).toEqual([]);
  expect(model.requests('main')).toHaveLength(1);
  expect(model.requests('main')[0]?.userTextsSinceReply).toEqual(['Print a reply.']);
  expect(cli.stdoutTail()).toBe('• Printed.\n\n');
  const { requested, loaded, natives } = JSON.parse(await readFile(record, 'utf8')) as { requested: string[]; loaded: string[]; natives: string[] };
  expect(loaded.some((url) => url.startsWith('file:'))).toBe(true);
  expect(requested.filter((name) => name === '@mariozechner/clipboard')).toEqual([]);
  const dependencies = [...loaded, ...natives].map((file) => file.replaceAll('\\', '/'));
  expect(dependencies.filter((file) => file.includes('/@mariozechner/clipboard'))).toEqual([]);
});
