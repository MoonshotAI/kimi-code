import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { agent as helper, bash, call, held, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IProjectStoreService } from '#/features/project/projectStore';
import type { ProjectRoleAccess } from '#/features/project/projectTypes';
import type { IProjectWorktreeService } from '#/features/project/projectWorktrees';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const without = (...off: ProjectRoleAccess['off']): ProjectRoleAccess => ({ off, servers: {}, newServers: true });
const setAccess = (engine: ProjectEngine, access: ProjectRoleAccess | null) =>
  engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', { access });

async function idle(engine: ProjectEngine): Promise<void> {
  const main = await engine.loop(MAIN_AGENT_ID);
  await until('the coordinator is idle', () => main.snapshot().state === 'idle' && main.canDispatchImmediately());
}

/** What the thread was told about the last tool it called. */
const lastResult = (engine: ProjectEngine) => engine.lane('Alpha').requests().at(-1)!.texts('tool').at(-1);

async function openWith(
  open: ProjectEngineFixtures['open'],
  model: FakeModel,
  access: ProjectRoleAccess | null,
  worktrees?: Partial<IProjectWorktreeService>,
): Promise<ProjectEngine> {
  const engine = await open(worktrees === undefined ? {} : { worktrees });
  await setAccess(engine, access);
  model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
  return engine;
}

test('a change of the role applies from the next turn on; the thread and its helper are told and held to it', async ({ open, model }) => {
  const engine = await openWith(open, model, null);
  engine.lane('Alpha').script(
    held('first', bash('echo one')),
    say('One.'),
    bash('echo two'),
    helper({ description: 'Look', prompt: 'helper-task: run it' }),
    say('Two.'),
  );
  const route = model.route('helper', (request) => request.firstUserText.includes('helper-task'));
  route.script(bash('echo three'), say('The command was refused, so there is nothing more to say about it, sorry about that. It was not run at all.'));
  const { id } = await engine.create('Alpha', { role: 'writer' });
  await model.hold('first').reached();
  await setAccess(engine, without('commands'));
  model.hold('first').release();
  await engine.untilStatus(id, 'idle');
  expect(engine.lane('Alpha').requests()[1]!.texts('tool').at(-1)).toContain('one');

  await engine.prompt(id, 'more');
  await until('it answered', () => engine.lane('Alpha').requests().length === 5 && engine.thread(id).status === 'idle');
  expect(engine.lane('Alpha').requests()[2]!.rawBody).toContain('Your role does not allow you to run commands.');
  expect(engine.lane('Alpha').requests()[3]!.texts('tool').at(-1)).toContain('may not run commands');
  expect(route.requests()[1]!.texts('tool').at(-1)).toContain('may not run commands');
  await idle(engine);
});

test('a role without editing and commands keeps its threads in the main folder until the role allows it again', async ({ open, model }) => {
  const asked: boolean[] = [];
  const acquire: IProjectWorktreeService['acquire'] = async ({ changesNothing }) => {
    asked.push(changesNothing);
    return { kind: 'ready', workspace: { kind: 'main', path: '/tmp' }, notes: [] };
  };
  const engine = await openWith(open, model, without('edit', 'commands'), { acquire });
  engine.lane('Alpha').script(say('Read.'), bash('pwd'), say('Ran.'), say('Rested.'));
  const { id } = await engine.create('Alpha', { role: 'writer' });
  await engine.untilStatus(id, 'idle');
  expect(engine.lane('Alpha').requests()[0]!.rawBody).toContain('Your role may not change files there');
  await setAccess(engine, null);
  await engine.prompt(id, 'more');
  await until('it ran', () => engine.lane('Alpha').requests().length === 3 && engine.thread(id).status === 'idle');
  expect(asked).toEqual([true, false]);
  expect(engine.lane('Alpha').requests()[2]!.texts('tool').at(-1)).not.toContain('role');

  await setAccess(engine, without('edit', 'commands'));
  await engine.prompt(id, 'rest');
  await until('it rested', () => engine.lane('Alpha').requests().length === 4 && engine.thread(id).status === 'idle');
  expect(engine.lane('Alpha').requests()[3]!.rawBody).toContain('Your role does not allow you to edit files, run commands.');
  await idle(engine);
});

test('a list of disallowed tools is followed both ways, beside what was set for the thread alone', async ({ open, model }) => {
  const engine = await openWith(open, model, null);
  const store = engine.get(IProjectStoreService);
  const disallow = (disallowedTools: string[]) => store.writeRole(engine.projectId, 'writer', { disallowedTools });
  await disallow(['Bash']);
  engine.lane('Alpha').script(say('One.'), say('Two.'), say('Three.'));
  const { id } = await engine.create('Alpha', { role: 'writer', disallowedTools: ['Glob'] });
  await engine.untilStatus(id, 'idle');
  const offered = async (count: number) => {
    await engine.prompt(id, `turn ${String(count)}`);
    await until('it answered', () => engine.lane('Alpha').requests().length === count && engine.thread(id).status === 'idle');
    const loop = await engine.loop(id);
    return loop.data().disallowedTools?.toSorted();
  };
  expect((await engine.loop(id)).data().disallowedTools?.toSorted()).toEqual(['Bash', 'Glob']);
  await disallow(['WebSearch']);
  expect(await offered(2)).toEqual(['Glob', 'WebSearch']);
  await disallow([]);
  expect(await offered(3)).toEqual(['Glob']);
  await idle(engine);
});

test('a role without limits stays usable when its file loses its first part', async ({ open, model }) => {
  const engine = await openWith(open, model, null);
  engine.lane('Alpha').script(say('Ready.'), bash('echo ran'), say('Done.'));
  const { id } = await engine.create('Alpha', { role: 'writer' });
  await engine.untilStatus(id, 'idle');
  await writeFile(join(engine.get(IProjectStoreService).pathsOf(engine.projectId).rolesDir, 'writer.md'), 'Write.');
  await engine.prompt(id, 'more');
  await until('it answered', () => engine.lane('Alpha').requests().length === 3 && engine.thread(id).status === 'idle');
  expect(lastResult(engine)).toContain('ran');
  await idle(engine);
});

test('a role that cannot be read allows nothing; a deleted one leaves what it allowed last, also after a restart', async ({ open, model }) => {
  const engine = await openWith(open, model, without('web'));
  engine.lane('Alpha').script(say('Ready.'), bash('echo one'), say('One.'), bash('echo two'), say('Two.'), call('FetchURL', { url: 'https://example.com' }), say('Three.'));
  const { id } = await engine.create('Alpha', { role: 'writer' });
  await engine.untilStatus(id, 'idle');
  const answer = async (count: number) => {
    await engine.prompt(id, `turn ${String(count)}`);
    await until('it answered', () => engine.lane('Alpha').requests().length === count && engine.thread(id).status === 'idle');
    return lastResult(engine);
  };
  const store = engine.get(IProjectStoreService);
  const file = join(store.pathsOf(engine.projectId).rolesDir, 'writer.md');
  await writeFile(file, '---\nname: [\n---\nWrite.');
  expect(await answer(3)).toContain('cannot be read');
  await writeFile(file, '---\nname: Writer\naccess: {off: [web], newServers: true}\n---\nWrite.');
  await store.deleteRole(engine.projectId, 'writer');
  expect(await answer(5)).toContain('two');
  await idle(engine);
  await engine.restart();
  await engine.threads.list();
  expect(await answer(7)).toContain('may not search the web');
  await idle(engine);
});

test('a single tool that is off is refused to the thread and its helper, and the rest of its group stays', async ({ open, model }) => {
  const engine = await openWith(open, model, { off: [], offTools: ['FetchURL'], servers: {}, newServers: true });
  engine.lane('Alpha').script(
    call('FetchURL', { url: 'https://example.com' }),
    bash('echo ran'),
    helper({ description: 'Look', prompt: 'helper-task: fetch it' }),
    say('Done.'),
  );
  const route = model.route('helper', (request) => request.firstUserText.includes('helper-task'));
  route.script(call('FetchURL', { url: 'https://example.com' }), say('The page could not be fetched, because the tool is not allowed here.'));
  const { id } = await engine.create('Alpha', { role: 'writer' });
  await engine.untilStatus(id, 'idle');
  const requests = engine.lane('Alpha').requests();
  expect(requests[0]!.rawBody).toContain('Your role does not allow the tools FetchURL.');
  expect(requests[1]!.texts('tool').at(-1)).toContain('does not allow the tool FetchURL');
  expect(requests[2]!.texts('tool').at(-1)).toContain('ran');
  expect(route.requests()[1]!.texts('tool').at(-1)).toContain('does not allow the tool FetchURL');
  await idle(engine);
});
