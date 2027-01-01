import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, call, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, expect, test as base, vi } from 'vitest';

import { LOOP_CONTROL_SECTION } from '#/agent/loop/configSection';
import { IConfigService } from '#/app/config/config';
import { retryErrorFields } from '#/_base/utils/retry';
import { toKimiErrorPayload } from '#/errors';
import { IEventBus, interactions, onLoopEvent, turnOutcomeReason } from '#/index';

import { MOCK_PROVIDER, permissionModeServices, testkitAgentFixtures, type TestAgentContext, type TestkitAgentFixtures } from '../../harness';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

const HOST = 'api.example.test';
const LOSSES = [
  ['ENOTFOUND', `getaddrinfo ENOTFOUND ${HOST}`],
  ['ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:443'],
] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

/** From now on the given number of requests find nobody at the address, as while a laptop wakes up or a VPN reconnects. */
function loseNetwork(model: FakeModel, requests: number, [code, message]: readonly [code: string, message: string] = LOSSES[0]): { readonly lost: () => number } {
  const { fetch } = model;
  let lost = 0;
  vi.spyOn(model, 'fetch').mockImplementation(async (...request) => {
    if (lost === requests) return fetch(...request);
    lost += 1;
    throw new TypeError('fetch failed', { cause: Object.assign(new Error(message), { code }) });
  });
  return { lost: () => lost };
}

async function ask(agent: TestAgentContext, text: string): Promise<void> {
  await agent.rpc.prompt({ input: [{ type: 'text', text }] });
  await agent.untilTurnEnd();
}

const told = (agent: TestAgentContext, name: string) =>
  agent.allEvents.filter(({ type, event }) => type !== '[wire]' && event === name).map(({ args }) => args as Record<string, unknown>);

interface ObservedTurnEvent {
  readonly type: 'turn.ended' | 'turn.step.retrying';
  readonly [key: string]: unknown;
}

/** What a client is told about the turns of the session from now on. */
function turnsOf(agent: TestAgentContext): (type: ObservedTurnEvent['type']) => ObservedTurnEvent[] {
  const events: ObservedTurnEvent[] = [];
  const bus = agent.get(IEventBus);
  onLoopEvent(bus, 'turn.ended', (event) => {
    events.push({
      type: 'turn.ended',
      reason: turnOutcomeReason(event.outcome),
      ...(event.outcome.type === 'failed'
        ? { error: toKimiErrorPayload(event.outcome.error ?? new Error('Turn failed')) }
        : {}),
    });
  });
  onLoopEvent(bus, 'llm.retry', (event) => {
    if (event.reason === 'recovery') return;
    events.push({
      type: 'turn.step.retrying',
      failedAttempt: event.failedAttempt,
      nextAttempt: event.nextAttempt,
      maxAttempts: event.maxAttempts,
      delayMs: event.delayMs,
      ...retryErrorFields(event.error),
    });
  });
  return (type) => events.filter((event) => event.type === type);
}

for (const loss of LOSSES) {
  test(`a network that is gone for a moment (${loss[0]}) does not end the task, and no tool runs twice`, async ({ agent, model }) => {
    const turns = turnsOf(agent);
    await agent.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 2 });
    await agent.rpc.registerTool({ name: 'Deploy', description: 'Deploys the site.', parameters: { type: 'object', properties: {} } });
    const deploys = () => interactions.findAll({ kind: 'user_tool' }).filter(({ id }) => !before.has(id));
    const before = new Set(interactions.findAll({ kind: 'user_tool' }).map(({ id }) => id));
    model.script(call('Deploy', {}, { invalid: true }), say('Done.'));

    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Deploy it.' }] });
    await expect.poll(() => deploys().length, { timeout: TIMEOUTS.wait }).toBe(1);
    loseNetwork(model, 1, loss);
    interactions.respond(deploys()[0]!.id, { output: 'deployed' });
    await agent.untilTurnEnd();

    expect(turns('turn.ended')).toMatchObject([{ reason: 'completed' }]);
    expect(turns('turn.step.retrying')).toMatchObject([
      { failedAttempt: 1, nextAttempt: 2, maxAttempts: 2, errorMessage: `Cannot connect to ${HOST} (${loss[1]}). Check your network connection.` },
    ]);
    expect(deploys()).toHaveLength(1);
    expect(model.requests('main').map((request) => request.texts('tool').length)).toEqual([0, 1]);
  });
}

test('a subagent that starts while the network is gone waits for it like the main agent', async ({ agent, model }) => {
  await agent.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 2 });
  model.script(() => {
    loseNetwork(model, 1);
    return subagent({ description: 'Review files', prompt: 'Review a.ts.' });
  }, say('Reported.'));
  model.lane('subagent').script(say('Nothing wrong in a.ts.'));

  await ask(agent, 'Have a subagent review a.ts.');

  expect(told(agent, 'task.terminated').filter(({ info }) => (info as { status?: string } | undefined)?.status === 'failed')).toEqual([]);
  expect(model.requests('main').at(-1)!.texts('tool').at(-1)).toContain('Nothing wrong in a.ts.');
});

test('a network that stays away ends the turn with words the user can act on, and the next message goes on', async ({ agent, model }) => {
  const turns = turnsOf(agent);
  await agent.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 2 });
  model.script(say('Hello.'), say('Still here.'));
  await ask(agent, 'Hi');
  loseNetwork(model, 2);

  await ask(agent, 'Again');
  expect(turns('turn.ended').at(-1)).toMatchObject({
    reason: 'failed',
    error: { code: 'provider.connection_error', message: `Cannot connect to ${HOST} (getaddrinfo ENOTFOUND ${HOST}). Check your network connection.` },
  });

  await ask(agent, 'Once more');
  expect(turns('turn.ended').at(-1)).toMatchObject({ reason: 'completed' });
});

test('an address that has never answered fails at once and is named', async ({ agent, model }) => {
  const turns = turnsOf(agent);
  const network = loseNetwork(model, 1);

  await ask(agent, 'Hi');

  expect(network.lost()).toBe(1);
  expect(turns('turn.step.retrying')).toEqual([]);
  expect(turns('turn.ended')).toMatchObject([{
    reason: 'failed',
    error: { code: 'provider.connection_error', message: `Cannot connect to ${HOST} (getaddrinfo ENOTFOUND ${HOST}). Check the address of the model provider and your network connection.` },
  }]);
});

test("a first message sent to Kimi's own address without a network waits for it", async ({ agent, model }) => {
  agent.configure({ provider: { ...MOCK_PROVIDER, baseUrl: 'https://api.kimi.com/coding/v1' } });
  const turns = turnsOf(agent);
  await agent.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 2 });
  model.script(say('Good morning.'));
  loseNetwork(model, 1, ['ENOTFOUND', 'getaddrinfo ENOTFOUND api.kimi.com']);

  await ask(agent, 'Hi');

  expect(turns('turn.step.retrying')).toMatchObject([
    { nextAttempt: 2, errorMessage: 'Cannot connect to api.kimi.com (getaddrinfo ENOTFOUND api.kimi.com). Check your network connection.' },
  ]);
  expect(turns('turn.ended')).toMatchObject([{ reason: 'completed' }]);
});
