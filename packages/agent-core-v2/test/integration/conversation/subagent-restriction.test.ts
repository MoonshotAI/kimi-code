import { say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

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
