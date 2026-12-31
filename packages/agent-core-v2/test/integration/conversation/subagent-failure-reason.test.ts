import { deferred, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, bash, call, held, httpError, networkError, say, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { afterEach, expect, test as base, vi } from 'vitest';

import { LOOP_CONTROL_SECTION } from '#/agent/loop/configSection';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IConfigService } from '#/app/config/config';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';

import { createCommandRunner, execEnvServices, permissionModeServices, testkitAgentFixtures, type TestAgentContext, type TestkitAgentFixtures } from '../../harness';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

afterEach(() => {
  vi.useRealTimers();
});

const swarm = () => call('AgentSwarm', { description: 'Review files', prompt_template: 'Review {{item}}', items: ['a.ts', 'b.ts'] });

async function ask(agent: TestAgentContext, text: string): Promise<void> {
  await agent.rpc.prompt({ input: [{ type: 'text', text }] });
  await agent.untilTurnEnd();
}

function clientEvents(agent: TestAgentContext, name: string): readonly Record<string, unknown>[] {
  return agent.allEvents
    .filter(({ type, event }) => type !== '[wire]' && event === name)
    .map(({ args }) => args as Record<string, unknown>);
}

const clientReasons = (agent: TestAgentContext) => clientEvents(agent, 'subagent.failed').map(({ error }) => error);

const REJECTIONS = [
  { status: 400, message: 'Invalid request: unsupported parameter.' },
  { status: 401, message: 'Invalid Authentication' },
  { status: 403, message: 'You have reached your weekly usage limit.' },
  { status: 404, message: 'Not found the model kimi-typo or Permission denied' },
] as const;

for (const { status, message } of REJECTIONS) {
  test(`a subagent rejected with ${status} tells the parent model and the client why`, async ({ agent, model }) => {
    model.script(subagent({ description: 'Review files', prompt: 'Review a.ts.' }), say('Reported.'));
    model.lane('subagent').script(httpError(status, { message }));

    await ask(agent, 'Have a subagent review a.ts.');

    const result = model.requests('main').at(-1)!.texts('tool').at(-1)!;
    expect(result).toContain(`Reason: ${message}\n`);
    expect(result).toContain('stop_reason: provider_error');
    expect(clientReasons(agent)).toEqual([message]);
  });

  test(`swarm members rejected with ${status} tell the parent model and the client why`, async ({ agent, model }) => {
    await agent.rpc.enterSwarm({ trigger: 'manual' });
    model.script(swarm(), say('Reported.'));
    model.lane('subagent').script(httpError(status, { message }), httpError(status, { message }));

    await ask(agent, 'Review both files.');

    const result = model.requests('main').at(-1)!.texts('tool').at(-1)!;
    expect(result.split(`outcome="failed">${message}</subagent>`)).toHaveLength(3);
    expect(clientReasons(agent)).toEqual([message, message]);
  });
}

const EXHAUSTED: readonly { readonly failure: string; readonly step: () => ScriptedStep; readonly reason: string }[] = [
  { failure: 'a 429', step: () => httpError(429, { message: 'Too many requests, slow down.' }), reason: 'Too many requests, slow down.' },
  { failure: 'a 503', step: () => httpError(503, { message: 'Service unavailable.' }), reason: 'Service unavailable.' },
  { failure: 'a dropped connection', step: () => networkError(), reason: 'fetch failed' },
];

for (const { failure, step, reason } of EXHAUSTED) {
  test(`a subagent that runs out of retries on ${failure} tells the parent model and the client why`, async ({ agent, model }) => {
    await agent.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 2 });
    model.script(subagent({ description: 'Review files', prompt: 'Review a.ts.' }), say('Reported.'));
    model.lane('subagent').script(step(), step());

    await ask(agent, 'Have a subagent review a.ts.');

    expect(model.requests('subagent')).toHaveLength(2);
    expect(model.requests('main').at(-1)!.texts('tool').at(-1)).toContain(`Reason: ${reason}\n`);
    expect(clientReasons(agent)).toEqual([reason]);
  });
}

test('the notification for a failed background subagent tells the parent model why', async ({ agent, model }) => {
  const message = 'Invalid Authentication';
  model.script(subagent({ description: 'Review files', prompt: 'Review a.ts.', run_in_background: true }), say('Waiting.'), say('Reported.'));
  model.lane('subagent').script(held('rejection', httpError(401, { message })));

  await ask(agent, 'Review a.ts in the background.');
  model.hold('rejection').release();
  await agent.untilTurnEnd();

  const notification = model.requests('main').at(-1)!.userTextsSinceReply.at(-1)!;
  expect(notification).toContain('type="task.failed"');
  expect(notification).toContain(`Review files failed. Reason: ${message}\n`);
  expect(clientReasons(agent)).toEqual([message]);
});

test('a subagent refused while handling the end of its background command is reported as failed', async ({ model }) => {
  const message = 'You have reached your weekly usage limit.';
  const interim = 'The build is still running.';
  const buildEnds = deferred<number>();
  const build = createCommandRunner('building');
  const fixtures = testkitAgentFixtures(
    permissionModeServices('yolo'),
    execEnvServices({
      processRunner: { ...build, spawn: async (...args) => ({ ...await build.spawn(...args), wait: () => buildEnds.promise }) },
    }),
  );
  await fixtures.agent({ model }, async (agent) => {
    model.script(subagent({ description: 'Check the build', prompt: 'Run the build.' }), say('Reported.'));
    model.lane('subagent').script(
      bash({ command: 'run-build', description: 'Build', run_in_background: true }),
      say(interim),
      httpError(403, { message }),
    );

    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Have a subagent check the build.' }] });
    const ended = agent.untilTurnEnd();
    await expect.poll(() => model.requests('subagent').map(({ state }) => state), { timeout: TIMEOUTS.wait }).toEqual(['finished', 'finished']);
    const [{ subagentId }] = clientEvents(agent, 'subagent.spawned') as [{ subagentId: string }];
    const child = agent.get(IAgentLifecycleService).handleOf(subagentId)!;
    await child.accessor.get(IAgentLoopService).settled();
    expect(model.requests('main')).toHaveLength(1);
    buildEnds.resolve(0);
    await ended;

    const result = model.requests('main').at(-1)!.texts('tool').at(-1)!;
    expect(result).toContain('status: failed');
    expect(result).toContain(`Reason: ${message}\n`);
    expect(result.split('[partial output]')[1]).toContain(interim);
    expect(clientReasons(agent)).toEqual([message]);
    expect(clientEvents(agent, 'subagent.completed')).toEqual([]);
  });
});

test('a rate-limited swarm member is queued again and finishes', async ({ agent, model }) => {
  await agent.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 1 });
  await agent.rpc.enterSwarm({ trigger: 'manual' });
  model.script(swarm(), say('Reported.'));
  model.lane('subagent').script(
    httpError(429, { message: 'Slow down.' }),
    held('second member', say('No problems in this file.')),
    say('Found one problem in this file.'),
  );
  const suspended = agent.once('subagent.suspended');
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() });

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Review both files.' }] });
  const ended = agent.untilTurnEnd();
  let finished = false;
  void ended.then(() => { finished = true; }, () => { finished = true; });
  await suspended;
  for (let i = 0; i < 200 && model.requests('subagent').length < 2; i++) {
    await vi.advanceTimersByTimeAsync(100);
  }
  model.hold('second member').release();
  for (let i = 0; i < 200 && !finished; i++) {
    await vi.advanceTimersByTimeAsync(100);
  }
  vi.useRealTimers();
  await ended;
  expect(finished).toBe(true);

  const result = model.requests('main').at(-1)!.texts('tool').at(-1)!;
  expect(result).toContain('<summary>completed: 2</summary>');
  expect(clientReasons(agent)).toEqual([]);
});

test('a swarm member rejected with 403 is not queued again when the message mentions a rate limit', async ({ agent, model }) => {
  const message = 'Your plan has no rate limit for this model.';
  await agent.rpc.enterSwarm({ trigger: 'manual' });
  model.script(swarm(), say('Reported.'));
  model.lane('subagent').script(httpError(403, { message }), httpError(403, { message }));

  await ask(agent, 'Review both files.');

  expect(model.requests('subagent')).toHaveLength(2);
  expect(clientEvents(agent, 'subagent.suspended')).toEqual([]);
  expect(clientReasons(agent)).toEqual([message, message]);
});
