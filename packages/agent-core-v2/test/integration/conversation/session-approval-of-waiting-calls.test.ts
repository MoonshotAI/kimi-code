import { bash, batch, say } from '@moonshot-ai/testkit/model';
import { verifyModelOnce } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { interactions } from '#/human/interaction/facade';

import { createCommandRunner, createTestAgent, execEnvServices, permissionModeServices, type AgentTestContext } from '../../harness/agent';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness/testkit';

const RAN = 'the command ran';
const START = `printf '%s\\n' '${'a'.repeat(50)}'`;
const ONE = `${START} > one.txt`;
const TWO = `${START} > two.txt`;

const withRunner = base.extend('runner', () => createCommandRunner(RAN));
const test = withRunner.extend<TestkitAgentFixtures>({
  ...testkitAgentFixtures(),
  agent: async ({ model, runner }, use) => {
    const agent = createTestAgent({ model }, permissionModeServices('manual'), execEnvServices({ processRunner: runner }));
    try {
      await agent.open();
      await use(agent);
      verifyModelOnce(model);
    } finally {
      await agent.dispose();
    }
  },
});

const pending = () => interactions.findAll({ kind: 'approval', resolved: false });

async function ask(agent: AgentTestContext, model: TestkitAgentFixtures['model'], ...commands: string[]) {
  model.script(batch(...commands.map((command) => bash(command))), say('Done.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Run the commands.' }] });
  await vi.waitFor(() => expect(pending()).toHaveLength(commands.length));
  return pending();
}

function ranCount(model: TestkitAgentFixtures['model']): number {
  return model.requests('main')[1]!.texts('tool').filter((text) => text.includes(RAN)).length;
}

test.for([
  { name: 'a different command with the same preview', first: ONE, other: TWO },
  { name: 'a different executable with the same name', first: 'tool-check --version', other: './tool-check --version' },
  { name: 'a different command beside a long literal', first: "printf '" + 'x'.repeat(66_000) + "' > notes.txt", other: TWO },
])('a session approval runs the duplicate but keeps asking about $name', async ({ first, other }, { agent, model }) => {
  const [asked, waiting, duplicate] = await ask(agent, model, first, other, first);
  expect(waiting!.payload).toMatchObject({ display: { command: other } });
  interactions.respond(asked!.id, { decision: 'approved', scope: 'session' });

  await expect(interactions.wait(duplicate!.id, { timeoutMs: 5000 })).resolves.toEqual({ decision: 'approved', scope: 'session' });
  expect(pending()).toEqual([waiting]);
  interactions.respond(waiting!.id, { decision: 'rejected' });
  await agent.untilTurnEnd();

  expect(ranCount(model)).toBe(2);
});

test('approving once leaves the duplicate pending after the first command starts', async ({ agent, model, runner }) => {
  const [asked, waiting] = await ask(agent, model, ONE, ONE);
  interactions.respond(asked!.id, { decision: 'approved' });
  await vi.waitFor(() => expect(runner.spawn).toHaveBeenCalledOnce());
  expect(pending()).toEqual([waiting]);
  interactions.respond(waiting!.id, { decision: 'rejected' });
  await agent.untilTurnEnd();

  expect(ranCount(model)).toBe(1);
});
