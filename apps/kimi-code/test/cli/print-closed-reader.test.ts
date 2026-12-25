import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';

import { kimiCliCommand, kimiCliEnv, kimiServiceStubs, NETWORK_GUARD_PRELOAD, networkGuardEnv, TIMEOUTS, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, httpError, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

const LINES = Array.from({ length: 6_000 }, (_, index) => `Row ${index + 1} of the export, long enough to fill the pipe before anyone reads it.`);
const REPLY = LINES.join('\n');

interface Output {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

type Reader = 'reads all' | 'stops after the first chunk' | 'is gone';

function runPrint(testHome: TestHome, args: readonly string[], readers: { readonly stdout?: Reader | number; readonly stderr?: Reader } = {}): Promise<Output> {
  const command = kimiCliCommand();
  const imports = [...(command.imports ?? []), NETWORK_GUARD_PRELOAD.href].flatMap((specifier) => ['--import', specifier]);
  const child = spawn(process.execPath, [...imports, command.entry, ...args], {
    cwd: testHome.workspace,
    windowsHide: true,
    stdio: ['ignore', typeof readers.stdout === 'number' ? readers.stdout : 'pipe', 'pipe'],
    env: { ...kimiCliEnv(testHome), ...command.env, ...networkGuardEnv(join(testHome.root, 'network.log'), kimiServiceStubs()) },
  });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  const seen = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr'] as const) {
    const stream = child[name];
    const reader = readers[name] ?? 'reads all';
    if (reader === 'is gone') stream?.destroy();
    stream?.setEncoding('utf8').on('data', (text: string) => {
      seen[name] += text;
      if (reader === 'stops after the first chunk') stream.destroy();
    });
  }
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      resolve({ code, signal, ...seen });
    });
  });
}

for (const format of ['text', 'stream-json'] as const) {
  test(`kimi -p keeps the whole ${format} reply in the session when the reader stops early`, { timeout: TIMEOUTS.server * 2 }, async ({ model, testHome }) => {
    model.script(say(REPLY), say('There are 6000 rows.'));
    await model.listen();
    await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

    const cut = await runPrint(testHome, ['-p', 'Export every row.', '--output-format', format], { stdout: 'stops after the first chunk' });
    expect(cut.stderr).not.toContain('EPIPE');
    expect(cut.stderr).not.toContain('Session history was not fully saved');
    expect({ code: cut.code, signal: cut.signal }).toEqual({ code: 0, signal: null });

    const next = await runPrint(testHome, ['-c', '-p', 'How many rows are there?']);
    expect(next.code, next.stderr).toBe(0);
    expect(model.requests('main')[1]!.texts('assistant')).toEqual([REPLY]);
  });
}

test('kimi -p prints its reply and saves it when nobody reads stderr', { timeout: TIMEOUTS.server * 2 }, async ({ model, testHome }) => {
  model.script(say('Still here.'), say('Yes.'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const run = await runPrint(testHome, ['-p', 'Are you there?'], { stderr: 'is gone' });
  expect({ code: run.code, signal: run.signal, stdout: run.stdout }).toEqual({ code: 0, signal: null, stdout: '• Still here.\n\n' });

  expect((await runPrint(testHome, ['-c', '-p', 'Really?'])).code).toBe(0);
  expect(model.requests('main')[1]!.texts('assistant')).toEqual(['Still here.']);
});

test('kimi -p still exits with 1 when the turn fails after the reader has gone', { timeout: TIMEOUTS.server * 2 }, async ({ model, testHome }) => {
  model.script(httpError(401, { message: 'The API key was revoked.' }));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const run = await runPrint(testHome, ['-p', 'Are you there?'], { stdout: 'is gone' });
  expect(run.code).toBe(1);
  expect(run.stderr).toContain('The API key was revoked.');
});

test.runIf(process.platform === 'linux')('kimi -p fails when the disk its output goes to is full', { timeout: TIMEOUTS.server * 2 }, async ({ model, testHome }) => {
  model.script(say('Nowhere to go.'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));
  const full = openSync('/dev/full', 'w');
  onTestFinished(() => {
    closeSync(full);
  });

  const run = await runPrint(testHome, ['-p', 'Write it down.'], { stdout: full });
  expect(run.code).not.toBe(0);
  expect(run.stderr).toContain('ENOSPC');
});
