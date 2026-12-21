import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  kimiCliCommand,
  kimiCliEnv,
  kimiServiceStubs,
  TestProcess,
  TIMEOUTS,
  writeKimiConfig,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { bash, fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

function print(home: TestHome, prompt: string, session?: string): TestProcess {
  const cli = TestProcess.start({
    label: 'kimi -p background tasks',
    command: kimiCliCommand(),
    args: [...(session === undefined ? [] : ['-S', session]), '-p', prompt, '--output-format', 'stream-json'],
    cwd: home.workspace,
    env: kimiCliEnv(home),
    logDir: home.root,
    fetchStubs: kimiServiceStubs(),
  });
  onTestFinished(async () => {
    await cli.forceKill();
  });
  return cli;
}

async function output(cli: TestProcess) {
  const exit = await cli.closed;
  expect(exit.code, cli.stderrTail()).toBe(0);
  expect(await cli.networkViolations()).toEqual([]);
  return cli.stdoutTail().trim().split('\n')
    .map((line) => JSON.parse(line) as { role: string; content?: string; type?: string; session_id?: string });
}

const cases = [
  { name: 'defaults to steer', mode: 'steer', extra: {} },
  { name: 'honors legacy keep_alive_on_exit', mode: 'drain', extra: { background: { keep_alive_on_exit: true } } },
  { name: 'overrides legacy drain with steer', mode: 'steer', extra: { background: { keep_alive_on_exit: true }, task: { print_background_mode: 'steer' } } },
  { name: 'overrides legacy steer with drain', mode: 'drain', extra: { background: { print_background_mode: 'steer' }, task: { print_background_mode: 'drain' } } },
  { name: 'exits without waiting or reporting a stopped task', mode: 'exit', extra: { task: { print_background_mode: 'exit' } } },
] as const;

test.for(cases)('kimi -p $name', { timeout: TIMEOUTS.server * 2 }, async ({ mode, extra }, { model, testHome }) => {
  const started = 'The export has started.';
  const completed = 'The export is complete.';
  const result = join(testHome.workspace, 'report.txt');
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model), extra });
  model.script(
    bash({
      command: 'while [ ! -f release.go ]; do sleep 0.1; done; echo exported > report.txt',
      description: 'Export the report',
      run_in_background: true,
      timeout: 30,
    }),
    say(started),
    ...(mode === 'steer' ? [say(completed)] : []),
  );
  const cli = print(testHome, 'Start the export.');
  await cli.waitForLine((line) => line.includes(started));
  await expect(readFile(result, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  if (mode !== 'exit') await writeFile(join(testHome.workspace, 'release.go'), '');
  const records = await output(cli);
  const requests = model.requests('main');
  expect(requests[1]?.texts('tool').at(-1)).toContain('status: running');
  const count = mode === 'steer' ? 3 : 2;
  expect(requests).toHaveLength(count);
  const replies = records.filter((row) => row.role === 'assistant' && row.content).map((row) => row.content);
  expect(replies).toEqual(mode === 'steer' ? [started, completed] : [started]);
  const completion = requests[2]?.userTextsSinceReply.join('\n') ?? '';
  expect(completion.includes('type="task.completed"')).toBe(mode === 'steer');
  const contents = existsSync(result) ? await readFile(result, 'utf8') : undefined;
  expect(contents).toBe(mode === 'exit' ? undefined : 'exported\n');

  const session = records.find((row) => row.type === 'session.resume_hint')?.session_id;
  if (!session) throw new Error('The print command did not return a session to reopen.');
  const followUp = 'Check the next report.';
  model.script(say('Ready for the next report.'));
  const resumed = await output(print(testHome, followUp, session));
  expect(resumed).toContainEqual(expect.objectContaining({ role: 'assistant', content: 'Ready for the next report.' }));
  expect(model.requests('main')).toHaveLength(count + 1);
  expect(model.requests('main')[count]?.userTextsSinceReply).toEqual([followUp]);
});
