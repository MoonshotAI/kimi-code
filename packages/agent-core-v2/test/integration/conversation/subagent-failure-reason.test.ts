import { agent as subagent, call, held, httpError, networkError, say, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { afterEach, expect, test as base, vi } from 'vitest';

import { LOOP_CONTROL_SECTION } from '#/agent/loop/configSection';
import { IConfigService } from '#/app/config/config';

import { permissionModeServices, testkitAgentFixtures, type TestAgentContext, type TestkitAgentFixtures } from '../../harness';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

afterEach(() => {
  vi.useRealTimers();
});

const swarm = () => call('AgentSwarm', { description: 'Review files', tasks: [{ prompt: 'Review a.ts' }, { prompt: 'Review b.ts' }] });
const decodeEntities = (text: string): string =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&');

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
    model.script(swarm(), say('Launched.'), held('done', say('Reported.')));
    model.lane('subagent').script(httpError(status, { message }), httpError(status, { message }));
    const done = model.hold('done');

    await ask(agent, 'Review both files.');
    const doneReq = await done.reached();
    model.hold('done').release();

    const result = decodeEntities(doneReq.userTextsSinceReply.join('\n'));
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

test('a rate-limited swarm member is queued again and finishes', async ({ agent, model }) => {
  await agent.get(IConfigService).set(LOOP_CONTROL_SECTION, { maxAttemptsPerStep: 1 });
  model.script(swarm(), say('Launched.'), held('done', say('Reported.')));
  model.lane('subagent').script(
    httpError(429, { message: 'Slow down.' }),
    held('second member', say('No problems in this file.')),
    say('Found one problem in this file.'),
  );
  const suspended = agent.once('subagent.suspended');
  const done = model.hold('done');
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() });

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Review both files.' }] });
  await suspended;
  const otherFinished = agent.once('subagent.completed');
  model.hold('second member').release();
  await otherFinished;
  await vi.advanceTimersByTimeAsync(10_000);
  vi.useRealTimers();

  const doneReq = await done.reached();
  model.hold('done').release();
  const result = decodeEntities(doneReq.userTextsSinceReply.join('\n'));
  expect(result).toContain('<summary>completed: 2</summary>');
  expect(clientReasons(agent)).toEqual([]);
});

test('a swarm member rejected with 403 is not queued again when the message mentions a rate limit', async ({ agent, model }) => {
  const message = 'Your plan has no rate limit for this model.';
  model.script(swarm(), say('Launched.'), held('done', say('Reported.')));
  model.lane('subagent').script(httpError(403, { message }), httpError(403, { message }));
  const done = model.hold('done');

  await ask(agent, 'Review both files.');
  const doneReq = await done.reached();
  model.hold('done').release();

  expect(decodeEntities(doneReq.userTextsSinceReply.join('\n'))).toContain('<summary>failed: 2</summary>');
  expect(model.requests('subagent')).toHaveLength(2);
  expect(clientEvents(agent, 'subagent.suspended')).toEqual([]);
  expect(clientReasons(agent)).toEqual([message, message]);
});
