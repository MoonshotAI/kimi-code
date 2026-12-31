import { startServer } from '@moonshot-ai/kap-server';
import { createTestHome, installSession } from '@moonshot-ai/testkit/fixtures';
import { paced, say, think } from '@moonshot-ai/testkit/model';
import { kapFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

test('replay sample with streamed reasoning and differently paced replies', { timeout: 90_000 }, async ({ kap, model }) => {
  const { id } = await kap.createSession();
  for (const delay of [1, 7, 23, 1, 7, 23, 1, 7, 23, 1, 7, 23]) {
    model.script(paced(delay, think(['Here ', 'is ', 'my ', 'plan.'], say(['One ', 'two ', 'three.']))));
    await kap.prompt(id, 'What comes next?');
    expect((await kap.waitIdle(id)).last_turn_outcome).toBe('completed');
  }
});

const pairs = Array.from({ length: 9 }, (_, index) => {
  const pair = index === 0 ? 'warmup' : String(index);
  const groups = index % 2 === 1 ? ['baseline', 'observed'] : ['observed', 'baseline'];
  return groups.map(group => ({ count: 400, group, pair }));
}).flat();

base.for(pairs)('replay sample with $count turns across full REST pages ($group) pair $pair', { timeout: 120_000 }, async ({ count, group }, context) => {
  vi.stubEnv('REPLAY_CONTROL', group);
  const home = await createTestHome('replay-pages');
  try {
    let time = Date.now() - 86_400_000;
    const records: object[] = [{ type: 'metadata', protocol_version: '1.5', created_at: time }];
    const add = (data: object): void => {
      time += 1000;
      records.push({ ...data, time, agentId: 'main' });
    };
    add({ type: 'config.update', modelAlias: 'testkit', thinkingEffort: 'off' });
    for (let turnId = 0; turnId < count - 1; turnId++) {
      const promptId = 'prompt_' + turnId;
      const origin = { kind: 'user' };
      const input = [{ type: 'text', text: 'Question ' + turnId }];
      add({ type: 'turn.prompt', trigger: 'normal', turnId, promptId, origin, input });
      add({ type: 'context.append_message', message: { role: 'user', id: promptId, origin, content: input, toolCalls: [] } });
      const stepUuid = 'step-' + turnId;
      const loop = (data: object) => add({ type: 'context.append_loop_event', event: { turnId: String(turnId), step: 1, ...data } });
      loop({ type: 'step.begin', uuid: stepUuid });
      loop({ type: 'content.part', uuid: 'r-' + turnId, block: 0, stepUuid, startedAt: time, durationMs: turnId % 997,
        part: { type: 'think', think: 'Thinking through question ' + turnId, reasoningKey: 'reasoning_content' } });
      loop({ type: 'content.part', uuid: 'a-' + turnId, block: 1, stepUuid, startedAt: time, durationMs: 50,
        part: { type: 'text', text: 'Answer ' + turnId + '. ' + 'Review the files in this folder. '.repeat(24) } });
      loop({ type: 'step.end', uuid: stepUuid, finishReason: 'end_turn' });
      add({ type: 'turn.ended', turnId, reason: 'completed', durationMs: 5000, continuation: 'none' });
    }
    const { id } = await installSession(home, { title: 'History', lastPrompt: 'Question ' + (count - 2), written: time, records });
    const fixtures = kapFixtures({ home, startServer, provider: { maxContextSize: 8_000_000 }, verifyInvariants: true });
    await fixtures.model(context, async model => {
      await fixtures.kap({ ...context, model }, async kap => {
        const socket = await kap.connect();
        await socket.subscribe(id);
        await socket.close();
        model.script(paced(10, think(['A ', 'short ', 'thought.'], say(['End ', 'of ', 'history.']))));
        await kap.prompt(id, 'Continue this discussion.');
        expect((await kap.waitIdle(id)).last_turn_outcome).toBe('completed');
      });
    });
  } finally {
    vi.unstubAllEnvs();
    await home.remove();
  }
});
