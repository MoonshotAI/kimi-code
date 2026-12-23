import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { kimiCliCommand, kimiCliEnv, kimiServiceStubs, TestProcess, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { bash, fakeModelConfig, httpError, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

async function print(testHome: TestHome, args: readonly string[]): Promise<number | null> {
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

test('a session still asks before running commands after a kimi -p turn in it failed', { timeout: 120_000 }, async ({ model, testHome }) => {
  model.script(say('Ready.'), httpError(400), bash("printf 'reopened\\n' > reopened.txt"), say('Reopened.'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model), defaultPermissionMode: 'yolo' });
  const id = await startSession(testHome, 'manual');

  expect(await print(testHome, ['-S', id, '-p', 'This turn fails.'])).not.toBe(0);

  await withServer(testHome, async (server) => {
    await server.prompt(id, 'Write reopened.txt.');
    const approval = await server.waitForInteraction(id);
    expect(approval).toMatchObject({ kind: 'approval' });
    expect(existsSync(join(testHome.workspace, 'reopened.txt'))).toBe(false);
    await server.answer(id, approval.interaction_id, { kind: 'approval', decision: 'approved' });
    expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
  });
});

test('a session that never asks still runs commands without asking after a kimi -p turn in it', { timeout: 120_000 }, async ({ model, testHome }) => {
  model.script(say('Ready.'), say('Printed.'), bash("printf 'reopened\\n' > reopened.txt"), say('Reopened.'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model), defaultPermissionMode: 'manual' });
  const id = await startSession(testHome, 'yolo');

  expect(await print(testHome, ['-S', id, '-p', 'Say something.'])).toBe(0);

  await withServer(testHome, async (server) => {
    await server.prompt(id, 'Write reopened.txt.');
    expect((await server.waitIdle(id)).last_turn_outcome).toBe('completed');
    expect(await readFile(join(testHome.workspace, 'reopened.txt'), 'utf8')).toBe('reopened\n');
  });
});
