import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { held, say, write } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IProjectStoreService } from '#/features/project/projectStore';
import { ISessionProjectService } from '#/features/project/projectSession';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

async function modeOf(engine: ProjectEngine): Promise<string> {
  const main = await getOrRestoreAgent(engine.session, MAIN_AGENT_ID);
  return main!.accessor.get(IAgentPermissionModeService).mode;
}

const mainIdle = (engine: ProjectEngine) =>
  until('the chat is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());

test('deleting a project stops its threads, and its chat goes on as an ordinary session', async ({ open, model }) => {
  const engine = await open();
  const store = engine.get(IProjectStoreService);
  model.lane('main').script(say('Hello.'));
  await engine.prompt(MAIN_AGENT_ID, 'first');
  await until('the first answer', () => model.requests('main').length === 1);
  await mainIdle(engine);
  engine.lane('Alpha').script(held('alpha', say('Never said.')));
  const { id } = await engine.create('Alpha');
  await model.hold('alpha').reached();

  await store.delete(engine.projectId);
  expect(engine.thread(id)).toMatchObject({ status: 'stopped', lastTurn: { by: 'app' } });
  expect(engine.session.accessor.get(ISessionProjectService).projectId).toBeUndefined();
  expect((await engine.get(ISessionIndex).get(engine.sessionId))?.kimiProjectId).toBeUndefined();

  model.expectCacheBreak('the chat gets the tools of an ordinary session');
  const file = join(engine.home.workspace, 'app.ts');
  model.lane('main').script(write({ path: file, content: 'edited' }), say('Edited.'));
  await engine.prompt(MAIN_AGENT_ID, 'Edit the file.');
  await until('the edit', () => model.requests('main').length === 3);
  await mainIdle(engine);
  expect(await readFile(file, 'utf8')).toBe('edited');

  const request = model.requests('main')[1]!;
  const tools = request.view.tools.map((tool) => tool.name);
  expect(tools).toContain('Bash');
  expect(tools).toContain('Agent');
  for (const name of ['ThreadCreate', 'RoleWrite', 'SendMessage']) expect(tools).not.toContain(name);
  expect(request.rawBody).toContain('The user deleted the project of this conversation');
  expect(model.requests('main')[2]!.rawBody.split('The user deleted the project of this conversation')).toHaveLength(2);
});

test('the chat of a deleted project gets the permission mode an ordinary session has', async ({ open }) => {
  const engine = await open({ config: { defaultPermissionMode: 'manual' } });
  expect(await modeOf(engine)).toBe('yolo');
  await engine.get(IProjectStoreService).delete(engine.projectId);
  await until('manual mode', async () => (await modeOf(engine)) === 'manual');
  await until('the note is gone', async () => {
    const meta = await engine.session.accessor.get(ISessionMetadata).read();
    return Object.keys(meta.custom ?? {}).length === 0;
  });
});

test('a chat that is closed when its project is deleted is ordinary when it is opened', async ({ open }) => {
  const engine = await open({ config: { defaultPermissionMode: 'manual' } });
  await modeOf(engine);
  const manager = engine.get(ISessionManager);
  await manager.close(engine.sessionId);
  await engine.get(IProjectStoreService).delete(engine.projectId);
  expect((await engine.get(ISessionIndex).get(engine.sessionId))?.kimiProjectId).toBeUndefined();
  engine.session = (await manager.resume(engine.sessionId))!;
  expect(engine.session.accessor.get(ISessionProjectService).projectId).toBeUndefined();
  await until('manual mode', async () => (await modeOf(engine)) === 'manual');
});

test('a project stays when its threads cannot be stopped', async ({ open }) => {
  const engine = await open();
  const store = engine.get(IProjectStoreService);
  const failing = store.registerDeleteParticipant({
    prepare: () => Promise.reject(new Error('still busy')),
  });
  await mkdir(join(store.pathsOf(engine.projectId).rootDir, 'saved'));
  await writeFile(join(store.pathsOf(engine.projectId).rootDir, 'saved', 'a'), 'a');
  await expect(store.delete(engine.projectId)).rejects.toThrow('still busy');
  failing.dispose();
  expect(await store.get(engine.projectId)).toMatchObject({ name: 'Atlas' });
  expect(engine.session.accessor.get(ISessionProjectService).projectId).toBe(engine.projectId);
});
