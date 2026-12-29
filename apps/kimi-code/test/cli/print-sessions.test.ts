import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  kimiCliCommand,
  kimiCliEnv,
  kimiServiceStubs,
  TestProcess,
  type ProcessExit,
  TIMEOUTS,
  writeKimiConfig,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { bash, batch, fakeModelConfig, held, say, updateGoal } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

function startPrint(testHome: TestHome, args: readonly string[]): TestProcess {
  const cli = TestProcess.start({
    label: 'kimi -p sessions',
    command: kimiCliCommand(),
    args: [...args, '--output-format', 'stream-json'],
    cwd: testHome.workspace,
    env: kimiCliEnv(testHome),
    logDir: testHome.root,
    fetchStubs: kimiServiceStubs(),
  });
  onTestFinished(async () => {
    await cli.forceKill();
  });
  return cli;
}

async function exitOf(cli: TestProcess): Promise<ProcessExit> {
  const exit = await cli.closed;
  expect(await cli.networkViolations()).toEqual([]);
  return exit;
}

function records(cli: TestProcess): Record<string, unknown>[] {
  const stdout = cli.stdoutTail();
  expect(stdout.length).toBeLessThan(16 * 1024);
  expect(stdout.endsWith('\n')).toBe(true);
  return stdout.slice(0, -1).split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

test('kimi -p chains saved exchanges with -S and -c and rejects a concurrent writer without calling the model', { timeout: TIMEOUTS.server * 4 }, async ({ model, testHome }) => {
  model.script(say('First answer'), held('answer', say('Second answer')), say('Third answer'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model), promptPrediction: { enabled: false } });

  const first = startPrint(testHome, ['-p', 'Remember the first exchange.']);
  expect((await exitOf(first)).code, first.stderrTail()).toBe(0);
  const firstOutput = records(first);
  const sessionId = String(firstOutput.at(-1)!['session_id']);
  expect(firstOutput).toMatchObject([
    { role: 'meta', type: 'system.version', version: expect.any(String) },
    { role: 'assistant', content: 'First answer' },
    { role: 'meta', type: 'session.resume_hint', session_id: sessionId, command: `kimi -r ${sessionId}` },
  ]);

  const owner = startPrint(testHome, ['-S', sessionId, '-p', 'Remember the second exchange.']);
  try {
    await model.hold('answer').reached({ timeoutMs: TIMEOUTS.server });
    expect(model.requests('main')).toHaveLength(2);
    expect(model.requests('main')[1]!.texts('user').join('\n')).toContain('Remember the first exchange.');
    expect(model.requests('main')[1]!.texts('assistant')).toContain('First answer');
    expect(model.requests('main')[1]!.userTextsSinceReply).toEqual(['Remember the second exchange.']);

    const contender = startPrint(testHome, ['-S', sessionId, '-p', 'This prompt must not reach the model.']);
    expect((await exitOf(contender)).code, contender.stderrTail()).toBe(4);
    expect(records(contender)).toMatchObject([
      { role: 'meta', type: 'system.version', version: expect.any(String) },
      { type: 'error', code: 'session.occupied', message: expect.any(String) },
    ]);
    expect(contender.stderrTail()).not.toContain('To resume this session:');
    expect(model.requests('main')).toHaveLength(2);
  } finally {
    model.hold('answer').release();
  }
  expect((await exitOf(owner)).code, owner.stderrTail()).toBe(0);
  expect(records(owner)).toMatchObject([
    { role: 'meta', type: 'system.version', version: expect.any(String) },
    { role: 'assistant', content: 'Second answer' },
    { role: 'meta', type: 'session.resume_hint', session_id: sessionId, command: `kimi -r ${sessionId}` },
  ]);

  const continued = startPrint(testHome, ['-c', '-p', 'Recall both exchanges.']);
  expect((await exitOf(continued)).code, continued.stderrTail()).toBe(0);
  expect(records(continued)).toMatchObject([
    { role: 'meta', type: 'system.version', version: expect.any(String) },
    { role: 'assistant', content: 'Third answer' },
    { role: 'meta', type: 'session.resume_hint', session_id: sessionId, command: `kimi -r ${sessionId}` },
  ]);
  expect(model.requests('main')).toHaveLength(3);
  const request = model.requests('main')[2]!;
  expect(request.texts('user').join('\n')).toContain('Remember the first exchange.');
  expect(request.texts('user').join('\n')).toContain('Remember the second exchange.');
  expect(request.texts('assistant')).toEqual(['First answer', 'Second answer']);
  expect(request.userTextsSinceReply).toEqual(['Recall both exchanges.']);
});

test.for([
  { status: 'complete', code: 0 },
  { status: 'blocked', code: 3 },
] as const)('kimi -p reports a $status goal before its resume hint and exits with $code', { timeout: 90_000 }, async ({ status, code }, { model, testHome }) => {
  const objective = 'Evaluate the requested objective.';
  model.script(batch(say('Evaluating objective'), updateGoal(status, { id: 'goal-outcome' })), say('Goal outcome explanation'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model), promptPrediction: { enabled: false } });

  const cli = startPrint(testHome, ['-p', `/goal ${objective}`]);
  const exit = await exitOf(cli);
  const output = records(cli);

  expect(exit.code, cli.stderrTail()).toBe(code);
  expect(output).toMatchObject([
    { role: 'meta', type: 'system.version', version: expect.any(String) },
    {
      role: 'assistant', content: 'Evaluating objective',
      tool_calls: [{ type: 'function', id: 'goal-outcome', function: { name: 'UpdateGoal', arguments: JSON.stringify({ status }) } }],
    },
    { role: 'tool', tool_call_id: 'goal-outcome', content: expect.any(String) },
    { role: 'assistant', content: 'Goal outcome explanation' },
    { type: 'goal.summary', status, goalId: expect.any(String), reason: null, turnsUsed: expect.any(Number), tokensUsed: expect.any(Number), wallClockMs: expect.any(Number) },
    { role: 'meta', type: 'session.resume_hint', session_id: expect.any(String) },
  ]);
  expect(output.at(-1)).toMatchObject({ command: `kimi -r ${String(output.at(-1)!['session_id'])}` });
  expect(model.requests('main')).toHaveLength(2);
  expect(model.requests('main')[0]!.userTextsSinceReply).toEqual([objective]);
});

test('a session continued with kimi -p still asks before running commands when it is opened again', { timeout: 120_000 }, async ({ model, testHome }) => {
  model.script(
    say('Ready.'),
    bash("printf 'printed\\n' > printed.txt"),
    say('Printed.'),
    bash("printf 'reopened\\n' > reopened.txt"),
    say('Reopened.'),
  );
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...{ ...fakeModelConfig(model), defaultPermissionMode: 'yolo' }, promptPrediction: { enabled: false } });
  const startServer = () => KapProcess.start({ home: testHome, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } });

  const before = await startServer();
  let id: string;
  try {
    ({ id } = await before.createSession());
    await before.prompt(id, 'Ask me before you run anything.', { permissionMode: 'manual' });
    expect((await before.waitIdle(id)).last_turn_outcome).toBe('completed');
  } finally {
    await before.close();
  }

  const cli = startPrint(testHome, ['-S', id, '-p', 'Write printed.txt.']);
  expect((await exitOf(cli)).code, cli.stderrTail()).toBe(0);
  expect(await readFile(join(testHome.workspace, 'printed.txt'), 'utf8')).toBe('printed\n');

  const after = await startServer();
  try {
    await after.prompt(id, 'Write reopened.txt.');
    const approval = await after.waitForInteraction(id);
    expect(approval).toMatchObject({ kind: 'approval', tool_call_id: model.callId(3, 0) });
    expect(existsSync(join(testHome.workspace, 'reopened.txt'))).toBe(false);
    await after.answer(id, approval.interaction_id, { kind: 'approval', decision: 'approved' });
    expect((await after.waitIdle(id)).last_turn_outcome).toBe('completed');
    expect(await readFile(join(testHome.workspace, 'reopened.txt'), 'utf8')).toBe('reopened\n');
  } finally {
    await after.close();
  }
});
