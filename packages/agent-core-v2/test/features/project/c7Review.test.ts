import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { mergeKimiConfig, until, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { bash, call, fakeModelConfig, httpError, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IProjectStoreService } from '#/features/project/projectStore';
import { parseRole } from '#/features/project/projectRoles';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

function config(model: FakeModel): KimiConfig {
  const efforts = { supportEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium', capabilities: ['thinking'] };
  return [
    fakeModelConfig(model, { alias: 'alpha', modelName: 'alpha-model', ...efforts }),
    fakeModelConfig(model, { alias: 'beta', modelName: 'beta-model', type: 'anthropic', ...efforts }),
    { defaultModel: 'testkit', extra: { loop_control: { max_attempts_per_step: 1 } } },
  ].reduce((merged: KimiConfig, next: KimiConfig) => mergeKimiConfig(merged, next));
}

async function idle(engine: ProjectEngine): Promise<void> {
  const main = await engine.loop(MAIN_AGENT_ID);
  await until('the coordinator is idle', () => main.snapshot().state === 'idle' && main.canDispatchImmediately());
}

async function secondTurnAfter(
  engine: ProjectEngine,
  change: (file: string) => Promise<unknown>,
): Promise<string | undefined> {
  const { id } = await engine.create('Alpha', { role: 'writer' });
  await engine.untilStatus(id, 'idle');
  const store = engine.get(IProjectStoreService);
  await change(join(store.pathsOf(engine.projectId).rolesDir, 'writer.md'));
  await engine.prompt(id, 'more');
  await until('it answered', () => engine.lane('Alpha').requests().length === 3 && engine.thread(id).status === 'idle');
  await idle(engine);
  return engine.lane('Alpha').requests().at(-1)!.texts('tool').at(-1);
}

test('changing only the thinking level, as the message box of a thread sends it, keeps the model without switching', async ({ open, model }) => {
  await model.listen();
  const engine = await open({ config: config(model) });
  await engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', { models: [{ model: 'alpha' }, { model: 'beta' }] });
  model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(say('Ready.'), httpError(503, { message: 'Try later' }));
  const { id } = await engine.create('Alpha', { role: 'writer' });
  await engine.untilStatus(id, 'idle');
  await engine.threads.configure(id, { model: 'alpha', thinking: 'high' });
  await engine.prompt(id, 'more');
  await engine.untilStatus(id, 'failed');
  await idle(engine);
  expect(engine.thread(id)).toMatchObject({ model: 'alpha', thinking: 'high', status: 'failed' });
  expect(engine.lane('Alpha').requests().every((request) => request.view.model === 'alpha-model')).toBe(true);
});

test('a role file that was emptied or lost its first line does not allow everything', async ({ open, model }) => {
  const engine = await open({});
  await engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', { access: { off: ['commands'], servers: {}, newServers: true } });
  model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(say('Ready.'), bash('echo was-run'), say('Done.'));
  const result = await secondTurnAfter(engine, (file) => writeFile(file, ''));
  expect(result ?? '').not.toContain('was-run');
});

test('a tool that the role file no longer allows is refused from the next turn on', async ({ open, model }) => {
  const engine = await open({});
  model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(say('Ready.'), bash('echo was-run'), say('Done.'));
  const change = () => engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', { disallowedTools: ['Bash'] });
  const result = await secondTurnAfter(engine, change);
  expect(result ?? '').not.toContain('was-run');
});

test('control: the same change through `tools` is refused from the next turn on', async ({ open, model }) => {
  const engine = await open({});
  model.lane(MAIN_AGENT_ID).unscripted({ reply: say('Noted.') });
  engine.lane('Alpha').script(say('Ready.'), bash('echo was-run'), say('Done.'));
  const change = () => engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', { tools: ['Read'] });
  expect(await secondTurnAfter(engine, change)).not.toContain('was-run');
});

test('a group in `off` that is not known is not ignored without a word', () => {
  const { access } = parseRole('x', '---\nname: X\naccess: {off: [Commands, bash], newServers: true}\n---\nText', 0);
  expect(access?.off).not.toEqual([]);
});

test('RoleWrite that adds one limit does not take back another without saying that it exists', async ({ open, model }) => {
  const engine = await open({});
  await engine.get(IProjectStoreService).writeRole(engine.projectId, 'writer', { access: { off: ['commands'], servers: {}, newServers: true } });
  const main = model.lane(MAIN_AGENT_ID);
  main.script(call('RoleWrite', { role: 'writer', tools: { off: ['web'], new_servers: true } }), say('Done.'));
  await engine.prompt(MAIN_AGENT_ID, 'The writer may not search the web either.');
  await until('it answered', () => main.requests().length === 2);
  await idle(engine);
  const role = await engine.get(IProjectStoreService).readRole(engine.projectId, 'writer');
  const wasTold = /off: commands|not allow|may not run commands/.test(main.requests()[0]!.rawBody);
  expect(wasTold || role?.access?.off.includes('commands')).toBe(true);
});
