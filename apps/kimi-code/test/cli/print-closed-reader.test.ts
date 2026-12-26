import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';

import { kimiCliCommand, kimiCliEnv, kimiServiceStubs, NETWORK_GUARD_PRELOAD, networkGuardEnv, TIMEOUTS, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { bash, fakeModelConfig, httpError, say } from '@moonshot-ai/testkit/model';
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

type Reader = 'reads all' | 'stops after the first chunk' | 'is gone' | { readonly leaves: Promise<void> };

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
    if (typeof reader === 'object') void reader.leaves.then(() => stream?.destroy());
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

test('kimi -p ends after the turn when the reader has gone, however long a background command goes on', { timeout: TIMEOUTS.server * 2 }, async ({ model, testHome }) => {
  model.script(bash({ command: 'sleep 600', description: 'Long job', run_in_background: true }), say('It is running.'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const run = await runPrint(testHome, ['-p', 'Start the long job.'], { stdout: 'is gone' });
  expect({ code: run.code, signal: run.signal }, run.stderr).toEqual({ code: 0, signal: null });
  expect(model.requests('main')).toHaveLength(2);

  model.script(say('It was stopped.'));
  const next = await runPrint(testHome, ['-c', '-p', 'Is it still running?']);
  expect(next.code, next.stderr).toBe(0);
  expect(model.requests('main')[2]!.texts('user').join('\n')).toMatch(/Long job[^\n]* was stopped/);
});

for (const format of ['text', 'stream-json'] as const) {
  test(`kimi -p ends after the later turn whose ${format} output nobody read`, { timeout: TIMEOUTS.server * 2 }, async ({ model, testHome }) => {
    let leave!: () => void;
    const leaves = new Promise<void>((resolve) => {
      leave = resolve;
    });
    model.script(
      bash({ command: 'sleep 2', description: 'Short job', run_in_background: true }),
      say('The short one is running.'),
      () => {
        leave();
        return bash({ command: 'sleep 600', description: 'Long job', run_in_background: true });
      },
      say('Now the long one is running.'),
    );
    await model.listen();
    await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

    const run = await runPrint(testHome, ['-p', 'Start the jobs.', '--output-format', format], { stdout: { leaves } });
    expect({ code: run.code, signal: run.signal }, run.stderr).toEqual({ code: 0, signal: null });
    expect(model.requests('main')).toHaveLength(4);
  });
}

test('kimi -p does not start the next turn of a goal when the reader has gone', { timeout: TIMEOUTS.server * 2 }, async ({ model, testHome }) => {
  model.script(say('First part.'));
  model.lane('main').unscripted({ reply: say('More work.') });
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const run = await runPrint(testHome, ['-p', '/goal Ship the release'], { stdout: 'is gone' });
  expect(run.code, run.stderr).toBe(6);
  expect(run.stderr).toContain('Goal [active]');
  expect(model.requests('main').length).toBeLessThanOrEqual(2);
});

test('kimi -p still waits for a background command when only stderr has lost its reader', { timeout: TIMEOUTS.server * 2 }, async ({ model, testHome }) => {
  model.script(bash({ command: 'sleep 2; echo finished', description: 'Job', run_in_background: true }), say('It is running.'), say('It finished.'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const run = await runPrint(testHome, ['-p', 'Start the job.'], { stderr: 'is gone' });
  expect({ code: run.code, signal: run.signal }).toEqual({ code: 0, signal: null });
  expect(run.stdout).toBe('• It is running.\n\n• It finished.\n\n');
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
