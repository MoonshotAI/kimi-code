import { call, reply, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';

import { waitForPrompt } from '../../agent/loop/stubs';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const SP_RESTRICTION =
  'Do not launch subagents with Agent unless the user, AGENTS.md, or a skill asks for them, or the user turned on a multi-agent mode such as swarm or tower mode.';
const TOOL_RESTRICTION =
  'Do not launch a subagent unless the user explicitly asks for one, including delegation, parallel agents, or a named agent type.';

const SP_ANCHOR = 'Make independent tool calls in parallel in one response.';
const TOOL_ANCHOR = 'Launch a subagent to handle a task in its own context.';

const test = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures({
    initialConfig: {
      models: {
        'pro-alias': { provider: 'test-provider', model: 'k3.1-pro', maxContextSize: 1_000_000 },
        'pro-highspeed-alias': {
          provider: 'test-provider',
          model: 'k3.1-pro-highspeed',
          maxContextSize: 1_000_000,
        },
        'flash-alias': { provider: 'test-provider', model: 'k3.2-flash', maxContextSize: 1_000_000 },
      },
    },
  }),
);

const completed = expect.objectContaining({
  event: 'turn.ended',
  args: expect.objectContaining({ reason: 'completed' }),
});

type ModelRequestView = ReturnType<TestkitAgentFixtures['model']['requests']>[number]['view'];

function agentToolDescription(view: ModelRequestView): string {
  const agentTool = view.tools.find((tool) => tool.name === 'Agent');
  expect(agentTool, 'Agent tool is sent to the model').toBeDefined();
  expect(agentTool!.description).toBeTypeOf('string');
  return agentTool!.description!;
}

async function runTurn(agent: TestkitAgentFixtures['agent'], modelAlias: string, text: string): Promise<void> {
  await agent.rpc.setModel({ model: modelAlias });
  await agent.rpc.prompt({ input: [{ type: 'text', text }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
}

test('puts subagent restrictions on the wire only for k3.1-pro and k3.1-pro-highspeed model names, including across mid-session model switches', async ({ agent, model }) => {
  model.script(say('flash ok'), say('pro ok'), say('highspeed ok'));

  await runTurn(agent, 'flash-alias', 'flash turn');
  await runTurn(agent, 'pro-alias', 'pro turn');
  await runTurn(agent, 'pro-highspeed-alias', 'pro highspeed turn');

  const requests = model.requests('main').map((request) => request.view);
  expect(requests).toHaveLength(3);
  expect(requests.map((view) => view.model)).toEqual([
    'k3.2-flash',
    'k3.1-pro',
    'k3.1-pro-highspeed',
  ]);

  const [flash, pro, highspeed] = requests;

  expect(flash!.system).toContain('# Tool use');
  expect(flash!.system).toContain(SP_ANCHOR);
  expect(flash!.system).not.toContain(SP_RESTRICTION);
  expect(agentToolDescription(flash!)).toContain(TOOL_ANCHOR);
  expect(agentToolDescription(flash!)).toContain('Writing the prompt:');
  expect(agentToolDescription(flash!)).not.toContain(TOOL_RESTRICTION);

  for (const view of [pro!, highspeed!]) {
    expect(view.system).toContain(`${SP_ANCHOR}\n\n${SP_RESTRICTION}`);
    expect(agentToolDescription(view)).toContain(`${TOOL_ANCHOR}\n\n${TOOL_RESTRICTION}`);
    expect(agentToolDescription(view)).toContain('Writing the prompt:');
  }
});

test('keeps each model request prefix identical across turns and when switching between models and back', async ({ agent, model }) => {
  const turns = [
    { alias: 'pro-alias', modelName: 'k3.1-pro', restricted: true },
    { alias: 'pro-highspeed-alias', modelName: 'k3.1-pro-highspeed', restricted: true },
    { alias: 'pro-alias', modelName: 'k3.1-pro', restricted: true },
    { alias: 'pro-highspeed-alias', modelName: 'k3.1-pro-highspeed', restricted: true },
    { alias: 'flash-alias', modelName: 'k3.2-flash', restricted: false },
    { alias: 'flash-alias', modelName: 'k3.2-flash', restricted: false },
    { alias: 'pro-alias', modelName: 'k3.1-pro', restricted: true },
  ];
  model.script(...turns.map((turn) => say(`${turn.modelName} reply`)));

  for (const [index, turn] of turns.entries()) {
    await runTurn(agent, turn.alias, `turn ${String(index + 1)}`);
  }

  const views = model.requests('main').map((request) => request.view);
  expect(views.map((view) => view.model)).toEqual(turns.map((turn) => turn.modelName));

  const restrictedViews = views.filter((_, index) => turns[index]!.restricted);
  const unrestrictedViews = views.filter((_, index) => !turns[index]!.restricted);
  expect(restrictedViews).toHaveLength(5);
  expect(unrestrictedViews).toHaveLength(2);
  for (const view of restrictedViews) {
    expect(view.system).toContain(SP_RESTRICTION);
    expect(agentToolDescription(view)).toContain(TOOL_RESTRICTION);
  }
  for (const view of unrestrictedViews) {
    expect(view.system).not.toContain(SP_RESTRICTION);
    expect(agentToolDescription(view)).not.toContain(TOOL_RESTRICTION);
  }

  for (const indices of [[0, 2, 6], [1, 3], [4, 5]]) {
    const [first, ...rest] = indices.map((index) => views[index]!);
    for (const view of rest) {
      expect(view.system).toBe(first!.system);
      expect(agentToolDescription(view)).toBe(agentToolDescription(first!));
    }
  }
});

test('keeps /btw side-question requests on the main conversation prefix for restricted and unrestricted models', async ({ agent, model }) => {
  const aliases = ['pro-alias', 'pro-highspeed-alias', 'flash-alias'] as const;
  for (const [index, alias] of aliases.entries()) {
    model.script(say(`${alias} main 1`), say(`${alias} main 2`));
    await runTurn(agent, alias, `main question ${index} a`);
    await runTurn(agent, alias, `main question ${index} b`);

    const btwId = await agent.rpc.startBtw({});
    const btwHandle = agent.get(IAgentLifecycleService).handleOf(btwId);
    expect(btwHandle).toBeDefined();
    const btwLoop = btwHandle!.accessor.get(IAgentLoopService);
    model.lane('subagent').script(say(`${alias} side reply`));
    const prompt = await btwLoop.submit({
      role: 'user',
      content: [{ type: 'text', text: `side question ${index}` }],
    });
    expect((await waitForPrompt(btwLoop, prompt.id, 'settled')).state).toBe('completed');

    model.script(say(`${alias} main 3`));
    await runTurn(agent, alias, `main question ${index} c`);
  }

  const mainViews = model.requests('main').map((request) => request.view);
  const btwViews = model.requests('subagent').map((request) => request.view);
  expect(mainViews).toHaveLength(9);
  expect(btwViews.map((view) => view.model)).toEqual(['k3.1-pro', 'k3.1-pro-highspeed', 'k3.2-flash']);

  for (const [index, btwView] of btwViews.entries()) {
    const beforeBtw = mainViews[index * 3 + 1]!;
    const afterBtw = mainViews[index * 3 + 2]!;
    const restricted = btwView.model !== 'k3.2-flash';

    expect(btwView.system).toBe(beforeBtw.system);
    expect(btwView.tools).toEqual(beforeBtw.tools);
    expect(btwView.messages.slice(0, beforeBtw.messages.length)).toEqual(beforeBtw.messages);
    expect(btwView.system.includes(SP_RESTRICTION)).toBe(restricted);
    expect(agentToolDescription(btwView).includes(TOOL_RESTRICTION)).toBe(restricted);

    expect(afterBtw.system).toBe(beforeBtw.system);
    expect(afterBtw.tools).toEqual(beforeBtw.tools);
    expect(afterBtw.messages.slice(0, beforeBtw.messages.length)).toEqual(beforeBtw.messages);
  }

  const entries = model.promptCache();
  expect(entries.every((entry) => entry.break === undefined)).toBe(true);
  const sideEntries = entries.filter((entry) => entry.role === 'subagent');
  expect(sideEntries).toHaveLength(3);
  for (const side of sideEntries) {
    const baseline = entries.findLast(
      (entry) => entry.role === 'main' && entry.model === side.model && entry.request < side.request,
    );
    expect(side.reusedFrom).toBe(baseline?.request);
    expect(side.reusedTokens).toBeGreaterThanOrEqual(baseline?.totalTokens ?? Number.POSITIVE_INFINITY);
  }
});

test('applies subagent restrictions uniformly to task subagents on restricted models across steps', async ({ agent, model }) => {
  await agent.rpc.setPermission({ mode: 'yolo' });
  await agent.rpc.setModel({ model: 'pro-alias' });
  model.script(
    call('Agent', { description: 'read a file', prompt: 'Read package.json and summarize.' }, { id: 'call_agent' }),
    say('main done'),
  );
  model.lane('subagent').script(
    reply(say('reading'), call('Read', { path: 'package.json' }, { id: 'call_read' })),
    say('subagent done'),
  );

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'delegate a read' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const subagentViews = model.requests('subagent').map((request) => request.view);
  expect(subagentViews).toHaveLength(2);
  for (const view of subagentViews) {
    expect(view.model).toBe('k3.1-pro');
    expect(view.system).toContain(`${SP_ANCHOR}\n\n${SP_RESTRICTION}`);
  }
  expect(subagentViews[1]!.system).toBe(subagentViews[0]!.system);
  expect(subagentViews[1]!.tools).toEqual(subagentViews[0]!.tools);
  expect(model.promptCache().every((entry) => entry.break === undefined)).toBe(true);
});
