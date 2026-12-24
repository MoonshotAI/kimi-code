import { read, say, type ModelRequest, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { IAgentLoopService, IConfigService } from '#/index';

import { MOCK_PROVIDER, openTestAgent, permissionModeServices, useTestkitModel, type TestAgentContext } from '../../harness';

type Models = Record<string, { readonly maxContextSize?: number; readonly capabilities?: readonly string[] }>;

const model = useTestkitModel();
let session: TestAgentContext;

beforeEach(async () => {
  session = await openTestAgent(permissionModeServices('yolo'), { model: model() });
  session.configure({
    provider: MOCK_PROVIDER,
    modelCapabilities: { image_in: false, video_in: false, audio_in: false, thinking: false, tool_use: true, dynamically_loaded_tools: false },
  });
});

afterEach(() => session.dispose());

const config = () => session.get(IConfigService);
const requests = () => model().requests('main');
const names = ({ view }: ModelRequest) => view.tools.map(({ name }) => name);

/** Sends a message and returns what the model is told with it. */
async function ask(...steps: ScriptedStep[]): Promise<string> {
  model().script(...steps, say('All right.'));
  const sent = requests().length;
  const ended = session.untilTurnEnd();
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Go on.' }] });
  await ended;
  return requests()[sent]!.remindersSinceReply.join('\n');
}

/** What a refresh of the list of models does to the model of this session. */
async function refresh(change: { readonly maxContextSize?: number; readonly gains?: string }): Promise<void> {
  const models = config().get<Models>('models');
  const { maxContextSize, capabilities = [] } = models[MOCK_PROVIDER.model]!;
  await config().replace('models', {
    ...models,
    [MOCK_PROVIDER.model]: {
      ...models[MOCK_PROVIDER.model],
      maxContextSize: change.maxContextSize ?? maxContextSize,
      capabilities: change.gains === undefined ? capabilities : [...capabilities, change.gains],
    },
  });
}

const NOTHING = /(?!)/;
const clientTool = (name: string) => ({ name, description: `Runs ${name}.`, parameters: { type: 'object', properties: {} } });
const addVision = async () => config().replace('models', {
  ...config().get<Models>('models'),
  'provider/vision': { provider: 'test-provider', model: 'vision-model', maxContextSize: 262_144, capabilities: ['image_in', 'tool_use'] },
});

// The fake model also fails a test when a request does not start with what the model read before.
it.each<[string, readonly { readonly act: () => unknown; readonly says?: readonly string[]; readonly silent?: RegExp }[]]>([
  ['the client brings tools and takes one away', [
    { act: async () => { await session.rpc.registerTool(clientTool('Lookup')); await session.rpc.registerTool(clientTool('Echo')); }, says: ['Lookup', 'Echo'] },
    { act: () => session.rpc.unregisterTool({ name: 'Lookup' }), says: ['Lookup'], silent: /Echo/ },
  ]],
  ['the subagents get another model', [
    { act: async () => { await addVision(); await config().replace('secondaryModel', { defaultModel: 'provider/vision', models: { 'provider/vision': 'reads images' } }); }, says: ['provider/vision', 'reads images'], silent: /Launch|subagent_type/ },
  ]],
  ['the limits for reading files change', [{ act: () => config().set('read', { maxChars: 12_345, defaultMaxChars: 6_789 }), silent: /12,?345|6,?789/ }]],
  ['the model learns to see pictures', [{ act: () => refresh({ gains: 'image_in' }), silent: /ReadMediaFile/ }]],
  ['the model learns to see videos', [{ act: () => refresh({ gains: 'video_in' }), silent: /ReadMediaFile/ }]],
  ['the model learns to think', [{ act: () => refresh({ gains: 'thinking' }) }]],
])('the model keeps the tools it started with when %s', async (_, changes) => {
  await session.get(IAgentLoopService).bindProfile({ profile: 'agent', model: MOCK_PROVIDER.model });
  await ask();
  const { system, tools } = requests()[0]!.view;
  expect(names(requests()[0]!)).toEqual(expect.arrayContaining(['Read', 'Agent']));
  for (const { act, says = [], silent = NOTHING } of changes) {
    await act();
    const told = await ask();
    for (const text of says) expect(told).toContain(text);
    expect(told).not.toMatch(silent);
    expect(await ask()).toBe('');
  }
  await session.rpc.undoHistory({ count: 1 });
  await ask();
  model().lane('compaction').script(say('Summary.'));
  const compacted = session.once('compaction.completed');
  await session.rpc.beginCompaction({});
  await compacted;
  const last = requests().at(-1)!.view.messages;
  const [compaction] = model().requests('compaction');
  expect(compaction!.view.messages.slice(0, last.length)).toEqual(last);
  for (const { view } of [...requests(), compaction!]) expect([view.system, view.tools]).toEqual([system, tools]);
});

it('a tool the user turned off stays in the list but does not run until it is turned on again', async () => {
  await ask();
  await config().set('tools', { disabled: ['Read'] });
  const missing = read('/none/notes.txt');
  await ask(missing);
  expect(requests().at(-1)!.texts('tool').at(-1)).toContain('Tool "Read" is disabled');
  await config().set('tools', { disabled: [] });
  await ask(missing);
  expect(requests().at(-1)!.texts('tool').at(-1)).toContain('"/none/notes.txt" does not exist');
  for (const { view } of requests()) expect(view.tools).toEqual(requests()[0]!.view.tools);
});

it('a smaller context window shortens the answers the model may give', async () => {
  const longest = ({ body }: ModelRequest) => {
    const { max_tokens: old, max_completion_tokens: current } = body as { max_tokens?: number; max_completion_tokens?: number };
    return current ?? old;
  };
  await ask();
  expect(longest(requests()[0]!)).toBeGreaterThan(64_000);
  await refresh({ maxContextSize: 64_000 });
  // The message right after the refresh may still go out with the old limit.
  await ask();
  await ask();
  expect(longest(requests()[2]!)).toBe(64_000);
});

it('a model that learns to load tools gets one more tool, and only once', async () => {
  await ask();
  await refresh({ gains: 'dynamically_loaded_tools' });
  await ask();
  model().expectCacheBreak('a model catalog refresh added a tool to the request', { at: 'header' });
  await ask();
  await ask();
  const [first, second, third, fourth] = requests();
  expect(names(first!)).not.toContain('select_tools');
  expect(second!.view.tools).toEqual(first!.view.tools);
  expect(names(third!)).toContain('select_tools');
  expect(third!.view.tools.filter(({ name }) => name !== 'select_tools')).toEqual(first!.view.tools);
  expect([fourth!.view.system, fourth!.view.tools]).toEqual([first!.view.system, third!.view.tools]);
});
