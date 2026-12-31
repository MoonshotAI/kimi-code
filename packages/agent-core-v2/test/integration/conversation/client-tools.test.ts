import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, batch, call, say, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { IAgentLoopService, interactions } from '#/index';

import { openTestAgent, permissionModeServices, useTestkitModel, type TestAgentContext } from '../../harness';

const model = useTestkitModel();
let session: TestAgentContext;

beforeEach(async () => {
  session = await openTestAgent(permissionModeServices('yolo'), { model: model() });
});

afterEach(() => session.dispose());

const tool = (name: string, description = `Runs ${name}.`) => ({
  name, description, parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
});
const use = (name: string, query: string, id?: string) => call(name, { query }, { invalid: true, id });
const settled = () => session.get(IAgentLoopService).settled();

async function send(...steps: ScriptedStep[]): Promise<void> {
  model().script(...steps);
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Go on.' }] });
}

/** The calls the client is asked to run, as soon as there are this many. */
async function calls(count: number) {
  const waiting = () => interactions.findAll({ kind: 'user_tool', resolved: false });
  await expect.poll(() => waiting().length, { timeout: TIMEOUTS.wait }).toBe(count);
  return waiting();
}

async function answer(output: string): Promise<void> {
  interactions.respond((await calls(1))[0]!.id, { output });
  await settled();
}

const asked = (count: number) => expect.poll(() => model().requests('main').length, { timeout: TIMEOUTS.wait }).toBe(count);
const results = (lane: 'main' | 'subagent' = 'main') => model().requests(lane).at(-1)!.texts('tool').map((text) => text.replace(/^Wall time: [\d.]+ seconds\n/, ''));
const registrations = async () => (await session.persistedWireRecords()).filter(({ type }) => type.endsWith('_user_tool'));

it('the client runs its own tools for the model', async () => {
  await session.rpc.registerTool(tool('Lookup'));
  await send(use('Lookup', 'moon', 'first'), say('It is full.'));
  const place = { turnId: 0, toolCallId: 'first' };
  expect(await calls(1)).toMatchObject([{ payload: { ...place, name: 'Lookup', args: { query: 'moon' } }, tags: { ...place, agentId: 'main', sessionId: 'test-session' } }]);
  await answer('full moon');
  expect(results()).toEqual(['full moon']);

  await send(use('Lookup', 'sun'));
  const [stopped] = await calls(1);
  await session.rpc.cancel({});
  await settled();
  expect(interactions.findAll({ kind: 'user_tool' }).find(({ id }) => id === stopped!.id)).toMatchObject({
    resolved: true, response: { output: 'User tool "Lookup" was aborted.', isError: true },
  });
});

it('subagents and reopened sessions keep the tools of the client', async () => {
  const dashboard = { ...tool('Dashboard'), disclosure: 'deferred' as const };
  await session.rpc.registerTool(tool('Lookup'));
  await session.rpc.registerTool(tool('Echo'));
  await session.rpc.unregisterTool({ name: 'Echo' });
  await session.rpc.registerTool(dashboard);
  // Both agents wait for the client at the same time, and their models chose the same id.
  model().lane('subagent').script(use('Lookup', 'sun', 'same'), use('Echo', 'sun'), say('No sun.'));
  await send(batch(subagent({ description: 'Look', prompt: 'Look for the sun.', run_in_background: true }), use('Lookup', 'moon', 'same')), say('Full moon.'), say('No sun today.'));
  const both = await calls(2);
  const [main, other] = ['moon', 'sun'].map((query) => both.find(({ payload }) => (payload as { args: { query: string } }).args.query === query)!);
  expect([main!.tags['agentId'], other!.tags['agentId']]).toEqual(['main', expect.not.stringMatching(/^main$/)]);
  interactions.respond(main!.id, { output: 'full moon' });
  await asked(2);
  interactions.respond(other!.id, { output: 'no sun', isError: true });
  await asked(3);
  await settled();
  expect(results('subagent')).toEqual([expect.stringMatching(/ERROR.*\nno sun$/s), expect.stringContaining('Tool "Echo" not found')]);

  const saved = await registrations();
  expect(saved).toMatchObject([
    { type: 'tools.register_user_tool', ...tool('Lookup') },
    { type: 'tools.register_user_tool', ...tool('Echo') },
    { type: 'tools.unregister_user_tool', name: 'Echo' },
    { type: 'tools.register_user_tool', ...dashboard },
  ]);
  const reopened = await session.resumeFromWire();
  await session.dispose();
  session = reopened;
  await send(use('Echo', 'moon'), use('Lookup', 'moon'), say('Still full.'));
  await answer('full moon');
  expect(results().slice(-2)).toEqual([expect.stringContaining('Tool "Echo" not found'), 'full moon']);
  expect(await registrations()).toEqual(saved);
});

it('a client can bring a tool under the name of one that does not work here, but not replace one that does', async () => {
  await session.rpc.registerTool(tool('WebSearch'));
  await send(use('WebSearch', 'moon'), say('It is full.'));
  await answer('full moon');
  expect(results()).toEqual(['full moon']);
  session.skipResumeCheck('the refused tool below is saved all the same, and a session that saved it cannot be reopened');
  await expect((async () => session.rpc.registerTool(tool('Bash')))()).rejects.toThrow('Tool "Bash" is already registered');
});
