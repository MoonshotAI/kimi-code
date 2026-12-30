import { bash, batch, say } from '@moonshot-ai/testkit/model';
import { verifyModelOnce } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import type { ApprovalResponse } from '#/agent/permissionPolicy/types';

import { createCommandRunner, createTestAgent, execEnvServices, permissionModeServices, type AgentTestContext } from '../../harness/agent';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness/testkit';

const RAN = 'the command ran';
const START = `printf '%s\\n' '${'a'.repeat(50)}'`;
const ONE = `${START} > one.txt`;
const TWO = `${START} > two.txt`;

const test = base.extend<TestkitAgentFixtures & { agent: AgentTestContext }>({
  ...testkitAgentFixtures(),
  agent: async ({ model }, use) => {
    const agent = createTestAgent({ model }, permissionModeServices('manual'), execEnvServices({ processRunner: createCommandRunner(RAN) }));
    try {
      await agent.open();
      await use(agent);
      verifyModelOnce(model);
    } finally {
      await agent.dispose();
    }
  },
});

async function waitingApprovals(agent: AgentTestContext) {
  const asked = () => agent.allEvents.filter((entry) => entry.event === 'requestApproval');
  await vi.waitFor(() => {
    expect(asked()).toHaveLength(2);
  });
  return asked().map((entry) => ({
    command: ((entry.args as { readonly display: { readonly command: string } }).display).command,
    respond: (answer: ApprovalResponse) => agent.snapshots.respond(entry, answer),
  }));
}

async function runBoth(agent: AgentTestContext, model: TestkitAgentFixtures['model'], first: string, second: string, answer: ApprovalResponse) {
  model.script(batch(bash(first), bash(second)), say('Done.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Run both commands.' }] });
  const [asked, waiting] = await waitingApprovals(agent);
  asked!.respond(answer);
  return waiting!;
}

function ranCount(model: TestkitAgentFixtures['model']): number {
  return model.requests('main')[1]!.texts('tool').filter((text) => text.includes(RAN)).length;
}

test('approving a command for the session also runs the same command waiting beside it', async ({ agent, model }) => {
  await runBoth(agent, model, ONE, ONE, { decision: 'approved', scope: 'session' });
  await agent.untilTurnEnd();

  expect(ranCount(model)).toBe(2);
});

test.for([
  { name: 'for the session, a different command with the same start', first: ONE, second: TWO, answer: { decision: 'approved', scope: 'session' } },
  { name: 'once, the same command', first: ONE, second: ONE, answer: { decision: 'approved' } },
] satisfies { name: string; first: string; second: string; answer: ApprovalResponse }[])(
  'approving $name keeps asking about the one waiting beside it',
  async ({ first, second, answer }, { agent, model }) => {
    const waiting = await runBoth(agent, model, first, second, answer);
    expect(waiting.command).toBe(second);
    waiting.respond({ decision: 'rejected' });
    await agent.untilTurnEnd();

    expect(ranCount(model)).toBe(1);
  },
);
