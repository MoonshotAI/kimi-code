import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { kimiCliCommand, kimiCliEnv, kimiServiceStubs, TestProcess, TIMEOUTS, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { bash, fakeModelConfig, held, httpError, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

function startPrint(testHome: TestHome, args: readonly string[]): TestProcess {
  const cli = TestProcess.start({
    label: 'kimi -p permission',
    command: kimiCliCommand(),
    args,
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

async function exitCodeOf(cli: TestProcess): Promise<number | null> {
  const exit = await cli.closed;
  expect(await cli.networkViolations()).toEqual([]);
  return exit.code;
}

async function withServer<T>(testHome: TestHome, run: (server: KapProcess) => Promise<T>): Promise<T> {
  const server = await KapProcess.start({ home: testHome, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } });
  try {
    return await run(server);
  } finally {
    await server.close();
  }
}

function startSession(testHome: TestHome, permissionMode: 'manual' | 'yolo'): Promise<string> {
  return withServer(testHome, async (server) => {
    const { id } = await server.createSession();
    await server.prompt(id, 'Remember how I want commands to run.', { permissionMode });
    expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
    return id;
  });
}

async function expectAsksBeforeRunning(testHome: TestHome, id: string): Promise<void> {
  await withServer(testHome, async (server) => {
    await server.prompt(id, 'Write reopened.txt.');
    const approval = await server.waitForInteraction(id);
    expect(approval).toMatchObject({ kind: 'approval' });
    expect(existsSync(join(testHome.workspace, 'reopened.txt'))).toBe(false);
    await server.answer(id, approval.interaction_id, { kind: 'approval', decision: 'approved' });
    expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
  });
}

test('a session still asks before running commands after a kimi -p turn in it failed', { timeout: TIMEOUTS.server * 4 }, async ({ model, testHome }) => {
  model.script(say('Ready.'), httpError(400), bash("printf 'reopened\\n' > reopened.txt"), say('Reopened.'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...{ ...fakeModelConfig(model), defaultPermissionMode: 'yolo' }, promptPrediction: { enabled: false } });
  const id = await startSession(testHome, 'manual');

  expect(await exitCodeOf(startPrint(testHome, ['-S', id, '-p', 'This turn fails.']))).not.toBe(0);

  await expectAsksBeforeRunning(testHome, id);
});

test.skipIf(process.platform === 'win32')('a session still asks before running commands after Ctrl+C stopped a kimi -p turn in it', { timeout: TIMEOUTS.server * 4 }, async ({ model, testHome }) => {
  model.script(say('Ready.'), held('printing', say('Printed.')), bash("printf 'reopened\\n' > reopened.txt"), say('Reopened.'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...{ ...fakeModelConfig(model), defaultPermissionMode: 'yolo' }, promptPrediction: { enabled: false } });
  const id = await startSession(testHome, 'manual');

  const cli = startPrint(testHome, ['-S', id, '-p', 'This turn takes long.']);
  await model.hold('printing').reached({ timeoutMs: TIMEOUTS.server });
  process.kill(cli.pid, 'SIGINT');
  expect(await exitCodeOf(cli)).toBe(130);

  await expectAsksBeforeRunning(testHome, id);
});

test('a session that never asks still runs commands without asking after a kimi -p turn in it', { timeout: TIMEOUTS.server * 4 }, async ({ model, testHome }) => {
  model.script(say('Ready.'), say('Printed.'), bash("printf 'reopened\\n' > reopened.txt"), say('Reopened.'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...{ ...fakeModelConfig(model), defaultPermissionMode: 'manual' }, promptPrediction: { enabled: false } });
  const id = await startSession(testHome, 'yolo');

  expect(await exitCodeOf(startPrint(testHome, ['-S', id, '-p', 'Say something.']))).toBe(0);

  await withServer(testHome, async (server) => {
    await server.prompt(id, 'Write reopened.txt.');
    expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
    expect(await readFile(join(testHome.workspace, 'reopened.txt'), 'utf8')).toBe('reopened\n');
    const { agent } = await server.rest.post<{ readonly agent: { readonly permission_mode?: string } }>(`/api/v1/sessions/${id}/profile`, {});
    expect(agent.permission_mode).toBe('yolo');
  });
});
