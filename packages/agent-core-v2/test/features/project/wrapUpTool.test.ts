import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { batch, call, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { projectEngineFixtures, type ProjectEngine, type ProjectEngineFixtures } from './projectEngine';

const test = base.extend<ProjectEngineFixtures>(projectEngineFixtures());

const mainIdle = (engine: ProjectEngine) =>
  until('the chat is idle', async () => (await engine.loop(MAIN_AGENT_ID)).canDispatchImmediately());

type Offered = { name: string; parameters?: { properties?: Record<string, unknown> } };
const inputsOf = (tools: readonly unknown[]) =>
  Object.keys((tools as readonly Offered[]).find(({ name }) => name === 'WrapUp')?.parameters?.properties ?? {});

/** The answers to calls of WrapUp by the coordinator, one after the other in one turn. */
async function wrapUps(engine: ProjectEngine, model: FakeModel, calls: readonly { args: Record<string, unknown>; invalid?: true }[]): Promise<readonly string[]> {
  model.script(...calls.map(({ args, invalid }) => call('WrapUp', { recap: 'Done.', ...args }, invalid ? { invalid } : undefined)), say('Over to you.'));
  await engine.prompt(MAIN_AGENT_ID, 'go');
  const last = await model.lane('main').waitForRequest(calls.length);
  await mainIdle(engine);
  return last.texts('tool');
}

test('the coordinator puts one question with two to four options, and each option is what the user sees', async ({ open, model }) => {
  const engine = await open();
  const ask = 'What next?';
  const [ok, noAsk, same, unseen, turned, link, empty, one, five, long] = await wrapUps(engine, model, [
    { args: { ask, options: ['  Merge PR 12\n into main ', 'Wait 👩‍💻', '先不合并'] } },
    { args: { options: ['Yes', 'No'] } },
    { args: { ask, options: ['Yes', ' Yes'] } },
    { args: { ask, options: ['Yes\u200B', 'No'] } },
    { args: { ask, options: ['Yes \u202Eon', 'No'] } },
    { args: { ask, options: ['Open [this](https://example.com)', 'No'] } },
    { args: { ask, options: ['   ', 'No'] } },
    { args: { ask, options: ['Yes'] }, invalid: true },
    { args: { ask, options: ['1', '2', '3', '4', '5'] }, invalid: true },
    { args: { ask, options: ['x'.repeat(81), 'No'] }, invalid: true },
  ]);
  expect(JSON.parse(ok!)).toEqual({ ok: true, recap: 'Done.', ask, options: ['Merge PR 12 into main', 'Wait 👩‍💻', '先不合并'], next: expect.stringContaining('Write your answer') });
  expect(noAsk).toContain('Give `ask` together with `options`');
  expect(same).toContain('Two options are the same');
  expect(unseen).toContain('cannot see');
  expect(turned).toContain('cannot see');
  expect(link).toContain('has a link');
  expect(empty).toContain('An option is empty');
  expect(one).toContain('must NOT have fewer than 2 items');
  expect(five).toContain('must NOT have more than 4 items');
  expect(long).toContain('must NOT have more than 80 characters');
});

test('options end the turn once the answer is written, after the other calls of the step ran', async ({ open, model }) => {
  const engine = await open();
  const lane = model.lane('main');
  lane.unscripted({ reply: say('Not asked for.') });
  const question = call('WrapUp', { recap: 'Ready.', ask: 'Merge?', options: ['Merge PR 12 into main', 'Wait'] });
  const asked = async (...replies: ReturnType<typeof say>[]) => {
    const before = model.requests('main').length;
    model.script(...replies);
    await engine.prompt(MAIN_AGENT_ID, 'go');
    await lane.waitForRequest(before);
    await mainIdle(engine);
    return { requests: model.requests('main').length - before, roles: (await engine.loop(MAIN_AGENT_ID)).history().slice(-3).map(({ role }) => role) };
  };

  expect(await asked(batch(say('PR 12 is ready.'), question, call('ThreadList', {})))).toEqual({ requests: 1, roles: ['assistant', 'tool', 'tool'] });
  expect(await asked(call('ThreadList', {}, { text: 'PR 12 is ready.' }), question)).toMatchObject({ requests: 2 });
  expect(await asked(question, say('PR 12 is ready.'))).toMatchObject({ requests: 2 });
  expect(await asked(call('WrapUp', { recap: 'Ready.', ask: 'Merge?' }, { text: 'PR 12 is ready.' }), say('Over to you.'))).toMatchObject({ requests: 2 });
});

test('a thread is not offered options, and a call with them is refused', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  const lane = engine.lane('Alpha');
  lane.script(call('WrapUp', { recap: 'Done.', ask: 'Which?', options: ['A', 'B'] }, { invalid: true }), say('Done.'));
  const { id } = await engine.create('Alpha');
  await engine.untilStatus(id, 'idle');
  expect(inputsOf(lane.requests()[0]!.view.tools)).toEqual(['recap', 'ask', 'status']);
  expect(lane.requests()[1]!.texts('tool').at(-1)).toContain("must NOT have additional property 'options'");
  expect(engine.thread(id).wrapUp).toBeUndefined();
  await mainIdle(engine);
});

/** Takes the options out of every stored WrapUp, the way a version without them wrote the chat. */
function withoutOptions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutOptions);
  if (value === null || typeof value !== 'object') return value;
  const entry = value as Offered;
  if (entry.name === 'WrapUp' && entry.parameters?.properties !== undefined) {
    const { options: _options, ...properties } = entry.parameters.properties;
    return { ...entry, parameters: { ...entry.parameters, properties } };
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, withoutOptions(child)]));
}

test('a chat from before the options gets them once, without a word about it', async ({ open, model }) => {
  const engine = await open();
  model.lane('main').unscripted({ reply: say('Noted.') });
  await engine.prompt(MAIN_AGENT_ID, 'hello');
  await model.lane('main').waitForRequest(0);
  await mainIdle(engine);
  const dir = engine.session.accessor.get(ISessionContext).sessionDir;
  const files = async () => (await readdir(dir, { recursive: true })).filter((name) => name.endsWith('wire.jsonl')).map((name) => join(dir, name));
  const settledRecords = async () => (await Promise.all((await files()).map((file) => readFile(file, 'utf8')))).join('\n').split('"tools.settled"').length;
  await engine.reboot();
  for (const file of await files()) {
    const lines = (await readFile(file, 'utf8')).split('\n').filter((line) => line.trim() !== '');
    await writeFile(file, `${lines.map((line) => JSON.stringify(withoutOptions(JSON.parse(line)))).join('\n')}\n`);
  }
  engine.session = (await engine.get(ISessionManager).resume(engine.sessionId))!;
  await until('WrapUp has the options', async () => inputsOf((await engine.loop(MAIN_AGENT_ID)).settledTools() ?? []).includes('options'));

  const before = model.requests('main').length;
  await engine.prompt(MAIN_AGENT_ID, 'after');
  const request = await model.lane('main').waitForRequest(before);
  await mainIdle(engine);
  expect(inputsOf(request.view.tools)).toEqual(['recap', 'ask', 'status', 'options']);
  expect(request.rawBody).not.toMatch(/<tools_(?:added|removed)>[^<]*WrapUp|WrapUp\\" has an update/);

  const records = await settledRecords();
  await engine.restart();
  await engine.prompt(MAIN_AGENT_ID, 'again');
  await mainIdle(engine);
  expect(await settledRecords()).toBe(records);
});
