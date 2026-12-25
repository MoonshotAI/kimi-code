import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { agent as helper, bash, call, held, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IProjectStoreService } from '#/features/project/projectStore';
import { ISessionInteractionBridge } from '#/features/project/sessionInteractionBridge';
import { interactions } from '#/index';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

/** Asks for approval unless the mode is auto, and changes nothing when it runs. */
const risky = 'rm -rf ./not-there-at-all';
const question = call('AskUserQuestion', {
  questions: [{ question: 'Which palette?', header: 'Palette', options: [{ label: 'Slate', description: 'Grey' }, { label: 'Sand', description: 'Warm' }], multi_select: false }],
});

const modeOf = (engine: ProjectEngine, agentId: string) =>
  engine.session.accessor.get(IAgentLifecycleService).handleOf(agentId)!.accessor.get(IAgentPermissionModeService);

async function start(open: ProjectEngineFixtures['open'], model: FakeModel): Promise<ProjectEngine> {
  const engine = await open();
  model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
  return engine;
}

async function settled(engine: ProjectEngine): Promise<void> {
  const main = await engine.loop(MAIN_AGENT_ID);
  await until('the coordinator is idle', () => main.snapshot().state === 'idle' && main.canDispatchImmediately());
}

const pendingOf = (engine: ProjectEngine, id: string) =>
  engine.session.accessor.get(ISessionInteractionBridge).pendingForThread(id);

async function toCoordinator(engine: ProjectEngine, id: string): Promise<number> {
  return (await engine.messaging.listMessages()).filter(
    (message) => message.from === id && message.content.includes('interaction_id:'),
  ).length;
}

test('a thread follows the project chat, keeps its own choice, and follows again', async ({ open, model }) => {
  const engine = await start(open, model);
  const follower = await engine.create('Follower', { autoStart: false });
  const own = await engine.create('Own', { autoStart: false });
  const told: string[] = [];
  engine.threads.onDidChangeThreads(({ threadId }) => told.push(threadId ?? ''));
  const chat = modeOf(engine, MAIN_AGENT_ID);
  const modes = () => [follower.id, own.id].map((id) => [engine.threads.permissionModeOf(id), modeOf(engine, id).mode]);
  expect(modes()).toEqual([['yolo', 'yolo'], ['yolo', 'yolo']]);

  await engine.threads.configure(own.id, { permissionMode: 'auto' });
  expect(engine.thread(own.id).permissionMode).toBe('auto');
  expect(modes()).toEqual([['yolo', 'yolo'], ['auto', 'auto']]);
  told.length = 0;
  chat.setMode('auto');
  expect(modes()).toEqual([['auto', 'auto'], ['auto', 'auto']]);
  await until('the follower is announced', () => told.includes(follower.id));
  expect(told).not.toContain(own.id);

  await engine.threads.configure(own.id, { permissionMode: 'yolo' });
  expect(engine.threads.permissionModeOf(own.id)).toBe('yolo');
  await engine.threads.configure(own.id, { permissionMode: 'auto' });
  expect(engine.thread(own.id).permissionMode).toBeUndefined();
  chat.setMode('yolo');
  expect(engine.threads.permissionModeOf(own.id)).toBe('yolo');
  await engine.threads.configure(own.id, { permissionMode: 'auto' });
  await engine.threads.configure(own.id, { permissionMode: null });
  expect(engine.threads.permissionModeOf(own.id)).toBe('yolo');
  expect(() => modeOf(engine, own.id).setMode('auto')).toThrow('permission modes');
});

test('the own choice and the mode of the chat survive a restart', async ({ open, model }) => {
  const engine = await start(open, model);
  const follower = await engine.create('Follower', { autoStart: false });
  const own = await engine.create('Own', { autoStart: false });
  modeOf(engine, MAIN_AGENT_ID).setMode('auto');
  await engine.threads.configure(own.id, { permissionMode: 'yolo' });
  await engine.restart();
  await engine.threads.list();
  await engine.loop(MAIN_AGENT_ID);
  expect(engine.threads.permissionModeOf(follower.id)).toBe('auto');
  expect(engine.threads.permissionModeOf(own.id)).toBe('yolo');
  await engine.loop(own.id);
  expect(modeOf(engine, own.id).mode).toBe('yolo');
});

test('it applies from the next tool call in a running turn, also for a helper; before, the user is asked', async ({ open, model }) => {
  const engine = await start(open, model);
  const lane = engine.lane('Alpha');
  lane.script(bash(risky), held('between', helper({ description: 'Clean', prompt: 'helper-task: clean up' })), bash(risky), say('Clean.'));
  const route = model.route('helper', (request) => request.firstUserText.includes('helper-task'));
  route.script(bash(risky), say('Everything that had to go is gone now, and nothing else in the folder was touched by the command that I ran.'));
  const { id } = await engine.create('Alpha');
  await until('it asks', () => pendingOf(engine, id).length === 1);
  const approval = pendingOf(engine, id)[0]!;
  await expect(
    engine.session.accessor.get(ISessionInteractionBridge).resolveInteraction({ interactionId: approval.id, decision: 'approved' }),
  ).rejects.toThrow('The user decides');
  interactions.respond(approval.id, { decision: 'approved' });
  await model.hold('between').reached();
  await engine.threads.configure(id, { permissionMode: 'auto' });
  model.hold('between').release();
  await engine.untilStatus(id, 'idle');
  expect(lane.requests()).toHaveLength(4);
  expect(route.requests()).toHaveLength(2);
  expect(pendingOf(engine, id)).toEqual([]);
  expect(await toCoordinator(engine, id)).toBe(0);
  await settled(engine);
});

test('what waits for the user when the thread stops asking goes to the coordinator, once', async ({ open, model }) => {
  const engine = await start(open, model);
  engine.lane('Alpha').script(bash(risky), say('Clean.'));
  const { id } = await engine.create('Alpha');
  await until('it asks', () => pendingOf(engine, id).length === 1);
  await engine.threads.configure(id, { permissionMode: 'auto' });
  await until('the coordinator is asked', async () => (await toCoordinator(engine, id)) === 1);
  await engine.threads.configure(id, { title: 'Alpha again' });
  await engine.session.accessor.get(ISessionInteractionBridge).resolveInteraction({ interactionId: pendingOf(engine, id)[0]!.id, decision: 'approved' });
  await engine.untilStatus(id, 'idle');
  expect(await toCoordinator(engine, id)).toBe(1);
  await settled(engine);
});

test('questions go to the coordinator or the user by the mode of the thread, not of the chat', async ({ open, model }) => {
  const engine = await start(open, model);
  const asks = async (title: string, mode: 'yolo' | 'auto') => {
    engine.lane(title).script(held(title, question), say('Slate it is.'));
    const { id } = await engine.create(title);
    await model.hold(title).reached();
    await engine.threads.configure(id, { permissionMode: mode });
    model.hold(title).release();
    await until('it asks', () => pendingOf(engine, id).length === 1);
    return id;
  };
  const alone = await asks('Alone', 'auto');
  await until('the coordinator is asked', async () => (await toCoordinator(engine, alone)) === 1);
  modeOf(engine, MAIN_AGENT_ID).setMode('auto');
  const asking = await asks('Asking', 'yolo');
  expect(await engine.untilStatus(asking, 'waiting_on_you')).toMatchObject({ statusNote: 'Which palette?' });
  expect(await toCoordinator(engine, asking)).toBe(0);
  for (const id of [alone, asking]) {
    interactions.respond(pendingOf(engine, id)[0]!.id, { answers: { 'Which palette?': 'Slate' } });
    await engine.untilStatus(id, 'idle');
  }
  expect(engine.lane('Alone').requests()[1]!.texts('tool').at(-1)).toContain('Slate');
  await settled(engine);
});

test('auto does not lift the role, a role that changes nothing, a folder taken back or the lock on approved scripts', async ({ open, model }) => {
  const engine = await start(open, model);
  const store = engine.get(IProjectStoreService);
  await store.writeRole(engine.projectId, 'writer', { access: { off: ['commands'], servers: {}, newServers: true } });
  const { role: readerRole } = await store.writeRole(engine.projectId, undefined, {
    name: 'Reader',
    access: { off: ['edit', 'commands'], servers: {}, newServers: true },
  });
  engine.lane('Role').script(bash('ls'), say('No.'));
  engine.lane('Reader').script(bash(risky), call('Write', { path: `${engine.home.workspace}/x.ts`, content: 'x' }), say('No.'));
  const folder = join(engine.home.home, 'extra');
  await mkdir(folder, { recursive: true });
  await store.grantPathAccess(engine.projectId, folder);
  await store.revokeAuthorizedPath(engine.projectId, folder);
  engine.lane('Free').script(bash(`cat ${engine.home.dataDir}/approvals/x`), call('Read', { path: join(folder, 'a.md') }), say('No.'));
  modeOf(engine, MAIN_AGENT_ID).setMode('auto');
  const role = await engine.create('Role', { role: 'writer' });
  await engine.untilStatus(role.id, 'idle');
  const reader = await engine.create('Reader', { role: readerRole.id });
  await engine.untilStatus(reader.id, 'idle');
  const free = await engine.create('Free');
  await engine.untilStatus(free.id, 'idle');
  const told = (title: string) => engine.lane(title).requests().flatMap((request) => request.texts('tool').at(-1) ?? []);
  expect(told('Role')).toEqual([expect.stringContaining('may not run commands')]);
  expect(told('Reader')).toEqual([expect.stringContaining("can't edit files or run commands"), expect.stringContaining("can't edit files or run commands")]);
  expect(told('Free')).toEqual([expect.stringContaining('approvals'), expect.stringContaining('took back')]);
  await settled(engine);
});
