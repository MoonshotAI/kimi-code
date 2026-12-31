import { deferred, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { bash, batch, call, createGoal, held, httpError, reply, say, think, thinkSigned, withUsage, type ReplyStep, type Step } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it, vi } from 'vitest';

import { abortError } from '@moonshot-ai/agent-core-v2/_base/utils/abort';
import type { PromptOrigin } from '@moonshot-ai/agent-core-v2/agent/contextMemory/types';
import { IAgentLoopService, IEventBus, interactions, ISessionRequestAttributionService, ITelemetryService } from '@moonshot-ai/agent-core-v2';
import { subscribeLegacyTurnEvents, type ProjectedTurnEvent } from '#/v2/legacyTurnProjector';
import { onLoopEvent } from '@moonshot-ai/agent-core-v2/agent/loop/agentLoopEvent';
import { turnEndedFactsOf } from '@moonshot-ai/agent-core-v2/agent/loop/outcome';
import { AgentErrorEvent } from '@moonshot-ai/agent-core-v2/features/mcp/agent/mcpEvents';

import {
  createCommandRunner,
  execEnvServices,
  externalHookServices,
  openTestAgent,
  permissionModeServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentInput,
} from '../../../agent-core-v2/test/harness';

const POLL = { timeout: TIMEOUTS.wait, interval: 5 };

type Shown = Partial<Record<string, unknown>> & { readonly type: ProjectedTurnEvent['type'] };

const model = useTestkitModel();
let session: TestAgentContext;
let shown: Shown[];

afterEach(async () => {
  vi.useRealTimers();
  await session.dispose();
});

async function open(...inputs: TestAgentInput[]): Promise<void> {
  session = await openTestAgent(permissionModeServices('auto'), ...inputs, { model: model() });
  await session.restorePersisted();
  shown = [];
  subscribeLegacyTurnEvents(session.get(IEventBus), {
    agentId: 'main',
    snapshot: () => loop().snapshot(),
    turnSummary: (turnId) => session.get(ISessionRequestAttributionService).turnSummary('main', turnId),
    onEvent: (event) => shown.push({ ...event }),
  });
}

const loop = () => session.get(IAgentLoopService);
const events = (...types: Shown['type'][]) => shown.filter(({ type }) => types.includes(type));

async function send(text: string, ...steps: Step[]): Promise<{ readonly ended: Promise<unknown> }> {
  model().script(...steps);
  const ended = session.untilTurnEnd();
  await session.rpc.prompt({ input: [{ type: 'text', text }], promptId: text });
  return { ended };
}

async function ask(text: string, ...steps: Step[]): Promise<void> {
  await (await send(text, ...steps)).ended;
}

interface Stop {
  readonly at?: Shown['type'];
  readonly shows?: string;
  readonly arrived?: number;
  readonly stop?: () => unknown;
}

async function askAndStop(text: string, answer: readonly ReplyStep[], { at = 'assistant.delta', shows = at, arrived = answer.length - 1, stop = () => session.rpc.cancel({}) }: Stop = {}): Promise<void> {
  const before = events(at).length;
  const { ended } = await send(text, held(text, reply(...answer), arrived));
  await expect.poll(() => JSON.stringify(events(at).slice(before)), POLL).toContain(shows);
  await stop();
  await ended;
}

const STOPPED = `user: <system-reminder>
The previous turn was interrupted by the user before completion; any partial output shown above is incomplete. The user's next message continues the conversation.
</system-reminder>`;
const received = (): string[] => model().requests('main').at(-1)!.view.messages.map(({ role, text }) => `${role}: ${text}`);
const stops = async () => (await session.persistedWireRecords()).filter(({ type }) => type === 'turn.cancel');

it('stopping an answer keeps what was written, and tells the model once that it was cut short', async () => {
  await open();
  await askAndStop('First', [say('Half an'), say(' answer')]);
  expect(events('turn.step.completed', 'turn.step.interrupted', 'turn.ended')).toEqual([
    expect.objectContaining({ type: 'turn.step.interrupted', turnId: 0, step: 1, reason: 'aborted' }),
    expect.objectContaining({ type: 'turn.ended', turnId: 0, reason: 'cancelled', interruptReason: 'user_cancelled' }),
  ]);
  expect(events('turn.step.interrupted')[0]).not.toHaveProperty('message');
  expect(await stops()).toMatchObject([{ turnId: 0, target: 'active', reason: 'user_cancelled' }]);
  expect(
    (await session.persistedWireRecords())
      .filter((r) => r.type === 'turn.cancel' || r.type === 'interruptionReminder.requested')
      .map((r) => r.type),
  ).toEqual(['turn.cancel', 'interruptionReminder.requested']);

  await ask('Second', say('Done.'));
  const first = ['user: First', 'assistant: Half an', STOPPED, 'user: Second'];
  expect(received()).toEqual(first);
  await askAndStop('Third', [say('Half another'), say(' answer')]);
  await ask('Fourth', say('Done too.'));
  expect(await session.rpc.cancel({})).toBe(false);
  const third = [...first, 'assistant: Done.', 'user: Third', 'assistant: Half another', STOPPED];
  expect(received()).toEqual([...third, 'user: Fourth']);

  model().expectCacheBreak('the message was taken back', { at: 'history' });
  await session.rpc.undoHistory({ count: 1 });
  await ask('Instead of the fourth', say('Fine.'));
  expect(received()).toEqual([...third, 'user: Instead of the fourth']);
  model().expectCacheBreak('the stopped turn was taken back', { at: 'history' });
  await session.rpc.undoHistory({ count: 2 });
  await ask('Instead of the third', say('Good.'));
  expect(received()).toEqual([...first, 'assistant: Done.', 'user: Instead of the third']);
});

it('stopping during the turn.ending hook still clears the request id and reply model', async () => {
  await open();
  const ending = deferred();
  const release = deferred();
  const hook = loop().addLoopHook({
    id: 'test-hold-turn-ending',
    point: 'turn.ending',
    hook: async () => {
      ending.resolve();
      await release.promise;
    },
  });
  try {
    const { ended } = await send('Wrap up', { ...say('All done.'), headers: { 'x-trace-id': 'req-ending' } });
    await ending.promise;
    expect(loop().snapshot().activeRequestId).toBe('req-ending');
    expect(await session.rpc.cancel({})).toBe(true);
    release.resolve();
    await ended;
  } finally {
    release.resolve();
    hook.dispose();
  }

  expect(events('turn.ended')).toEqual([
    expect.objectContaining({
      type: 'turn.ended',
      turnId: 0,
      reason: 'cancelled',
      interruptReason: 'user_cancelled',
      requestId: undefined,
      replyModel: undefined,
    }),
  ]);
  const saved = (await session.persistedWireRecords()).filter(({ type }) => type === 'turn.ended');
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ turnId: 0, reason: 'cancelled' });
  expect(saved[0]).not.toHaveProperty('requestId');
  expect(saved[0]).not.toHaveProperty('replyModel');

  await ask('Next', say('Carry on.'));
  expect(events('turn.ended').at(-1)).toMatchObject({ turnId: 1, reason: 'completed' });
});

it('of a stopped answer, only text and the thinking that the model signed before it are kept', async () => {
  await open();
  await askAndStop('Think', [think('pondering'), say('never shown')], { at: 'thinking.delta' });
  await askAndStop('Blank', [say('  '), say('never shown')]);
  await askAndStop('Unsigned', [think('wondering'), say('Without thoughts'), say('never shown')]);
  await askAndStop('Signed too early', [thinkSigned('musing', 'signature-0'), say('never shown')], { at: 'thinking.delta' });
  await askAndStop('Look', [say('Let me look.'), bash('ls')], { at: 'tool.call.delta', arrived: 2 });
  await askAndStop('Signed', [thinkSigned('reasoning', 'signature-1'), say('With thoughts'), think('on second thought'), say('never shown')], { at: 'thinking.delta', shows: 'on second thought' });
  await ask('Go on', say('Done.'));
  expect(received()).toEqual([
    'user: Think', STOPPED,
    'user: Blank', STOPPED,
    'user: Unsigned', 'assistant: Without thoughts', STOPPED,
    'user: Signed too early', STOPPED,
    'user: Look', 'assistant: Let me look.', STOPPED,
    'user: Signed', 'assistant: With thoughts', STOPPED,
    'user: Go on',
  ]);
  const { history } = await session.rpc.getContext({});
  const kept = history.filter(({ role }) => role === 'assistant').map(({ content }) => content.map((part) => part.type));
  expect(kept).toEqual([['text'], ['text'], ['think', 'text'], ['think', 'text']]);
  const { view, rawBody } = model().requests('main').at(-1)!;
  expect(view.messages.filter(({ role }) => role === 'assistant').map(({ reasoning, calls }) => [reasoning, calls])).toEqual([['', []], ['', []], ['reasoning', []]]);
  expect(rawBody).toContain('signature-1');
});

it('a turn that ends because its goal is cancelled keeps what was written, does not count as interrupted by the user, and lets a scheduled prompt that waits go on', async () => {
  await open();
  await session.rpc.createGoal({ objective: 'Finish the work.' });
  const scheduled = { kind: 'cron_job', jobId: 'daily', cron: '0 9 * * *', recurring: true, coalescedCount: 1, stale: false } as const;
  await askAndStop('Start', [say('Half an'), say(' answer')], {
    stop: async () => {
      model().script(say('Good morning.'));
      loop().notify({ message: { role: 'user', content: [{ type: 'text', text: 'Say good morning.' }], attributes: { origin: scheduled } } });
      await session.rpc.cancelGoal({});
    },
  });
  await loop().settled();
  expect(events('turn.step.completed', 'turn.step.interrupted', 'turn.ended')).toMatchObject([
    { type: 'turn.step.interrupted', reason: 'aborted', message: 'Goal cancelled' },
    { type: 'turn.ended', reason: 'cancelled', interruptReason: 'aborted' },
    { type: 'turn.step.completed' }, { type: 'turn.ended', reason: 'completed' },
  ]);
  expect(await stops()).toMatchObject([{ turnId: 0, target: 'active', reason: 'aborted' }]);
  expect(received()).toEqual(expect.arrayContaining(['user: Start', 'assistant: Half an', 'user: Say good morning.']));
  expect(received()).not.toContain(STOPPED);
});

it('stopping twice while a command does not exit ends the turn once, with one result for each call and all usage counted', async () => {
  const started = deferred();
  const exit = deferred();
  const runner = createCommandRunner('checked');
  await open(execEnvServices({
    processRunner: {
      ...runner,
      spawn: async (...args: Parameters<typeof runner.spawn>) => {
        if (args[1]!.at(-1)!.includes('build')) {
          started.resolve();
          await exit.promise;
        }
        return runner.spawn(...args);
      },
    },
  }));
  const { ended } = await send(
    'Work',
    withUsage({ input: 100, output: 50 }, reply(say('Checking.'), createGoal('Build it.'), call('SetGoalBudget', { value: 10, unit: 'tokens' }), bash('check'))),
    withUsage({ input: 7, output: 11 }, reply(say('Building.'), bash('build'))),
  );
  await started.promise;
  expect([loop().cancel(), loop().cancel()]).toEqual([true, true]);
  await ended;
  expect(await stops()).toHaveLength(1);
  expect(events('turn.step.completed', 'turn.step.interrupted', 'turn.ended')).toMatchObject([
    { type: 'turn.step.completed', step: 1, finishReason: 'tool_calls' },
    { type: 'turn.step.interrupted', step: 2, reason: 'aborted' },
    { type: 'turn.ended', reason: 'cancelled', interruptReason: 'user_cancelled' },
  ]);
  const usage = { inputOther: 107, output: 61, inputCacheRead: 0, inputCacheCreation: 0 };
  expect(await session.rpc.getUsage({})).toMatchObject({ total: usage, currentTurn: usage });
  expect(await session.rpc.getGoal({})).toMatchObject({ goal: { status: 'blocked', tokensUsed: 11, budget: { tokenBudgetReached: true } } });
  exit.resolve();

  await ask('Again', say('Done.'));
  expect(received().filter((line) => !/goal/i.test(line))).toEqual([
    'user: Work',
    'assistant: Checking.', expect.stringMatching(/^tool: [^]*checked$/),
    'assistant: Building.', expect.stringMatching(/^tool: [^]*The user manually interrupted "Bash"[^]*Do not retry automatically/),
    STOPPED,
    'user: Again',
  ]);
});

interface Waiting {
  readonly steps: readonly Step[];
  readonly summaries?: readonly Step[];
  readonly reached: () => Promise<() => unknown>;
  readonly asked: readonly unknown[];
}

it.each<[string, Waiting]>([
  ['the user to approve a command', {
    steps: [bash('deploy')],
    reached: async () => {
      const approval = await session.takeApprovalRequest();
      return () => approval.respond({ decision: 'approved' });
    },
    asked: ['user: Work', 'assistant: ', expect.stringContaining('Aborted before command started'), STOPPED],
  }],
  ['a summary of the conversation', {
    steps: [withUsage({ input: 990_000 }, bash('date'))],
    summaries: [held('summary', say('Never used.')), say('What was done.')],
    reached: async () => {
      await model().hold('summary').reached();
      return () => model().hold('summary').release();
    },
    asked: ['user: Work', expect.stringContaining('What was done.'), STOPPED],
  }],
  ['the next try', {
    steps: [httpError(429, { message: 'Slow down.' })],
    reached: async () => {
      await expect.poll(() => events('turn.step.retrying').length, POLL).toBe(1);
      return () => undefined;
    },
    asked: ['user: Work', STOPPED],
  }],
])('stopping a turn that waits for %s ends it at once, and the next message in the queue is answered', async (_, { steps, summaries = [], reached, asked }) => {
  const commands: string[] = [];
  const runner = createCommandRunner('it ran');
  await open(permissionModeServices('manual'), execEnvServices({
    processRunner: { ...runner, spawn: (...args: Parameters<typeof runner.spawn>) => { commands.push(args[1]!.at(-1)!); return runner.spawn(...args); } },
  }));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  model().lane('compaction').script(...summaries);
  await send('Work', ...steps);
  const goOn = await reached();
  await send('Next', say('Done.'));
  const before = commands.length;
  await session.rpc.cancel({});
  vi.useRealTimers();
  await expect.poll(() => events('turn.started', 'turn.ended').map(({ type, turnId, reason }) => [type, turnId, reason]), POLL).toEqual([
    ['turn.started', 0, undefined], ['turn.ended', 0, 'cancelled'],
    ['turn.started', 1, undefined], ['turn.ended', 1, 'completed'],
  ]);
  expect(events('turn.ended')).toMatchObject([{ interruptReason: 'user_cancelled', continuation: 'turn' }, { continuation: 'none' }]);
  expect(received()).toEqual([...asked, 'user: Next']);
  expect(interactions.findAll({ resolved: false, tags: { agentId: 'main' } })).toEqual([]);

  const requests = model().requests().length;
  await goOn();
  await loop().settled();
  expect(model().requests()).toHaveLength(requests);
  expect(commands).toHaveLength(before);
});

it('a stop does not end background commands: they keep running, and the model goes on by itself each time one finishes', async () => {
  const exits = new Map(['build', 'serve'].map((name) => [name, deferred<number>()]));
  const runner = createCommandRunner('');
  await open(execEnvServices({
    processRunner: {
      ...runner,
      spawn: async (...args: Parameters<typeof runner.spawn>) => {
        const exit = exits.get(args[1]!.at(-1)!.split(' ').at(-1)!)!;
        let exitCode: number | null = null;
        void exit.promise.then((code) => { exitCode = code; });
        return { ...await runner.spawn(...args), get exitCode() { return exitCode; }, wait: () => exit.promise, kill: async () => exit.resolve(143) };
      },
    },
  }));
  const inBackground = (name: string) => call('Bash', { command: name, description: name, run_in_background: true });
  const running = async () => (await session.rpc.getTasks({ activeOnly: true })).length;
  const finished = (name: string) => expect.stringMatching(new RegExp(`^user: <notification [^]*${name} completed`));
  model().script(batch(inBackground('build'), inBackground('serve')));
  await askAndStop('First', [say('Both are'), say(' running')]);
  await loop().settled();
  expect(model().requests('main')).toHaveLength(2);
  expect(events('turn.ended')).toMatchObject([{ reason: 'cancelled', continuation: 'background' }]);
  expect(await running()).toBe(2);

  model().script(say('The build is done.'));
  exits.get('build')!.resolve(0);
  await expect.poll(() => received().slice(-3), POLL).toEqual(['assistant: Both are', STOPPED, finished('build')]);
  await loop().settled();
  expect(await running()).toBe(1);
  expect(events('turn.ended').at(-1)).toMatchObject({ reason: 'completed', continuation: 'background' });

  model().script(say('Both are done.'));
  exits.get('serve')!.resolve(0);
  await expect.poll(() => received().slice(-2), POLL).toEqual(['assistant: The build is done.', finished('serve')]);
  await loop().settled();
  expect(events('turn.ended').at(-1)).toMatchObject({ reason: 'completed', continuation: 'none' });
});

it('going on after a stop asks the model again without a new message', async () => {
  await open();
  await askAndStop('First', [say('Half an'), say(' answer')]);
  const said = ['user: First', 'assistant: Half an', STOPPED];
  for (const answer of ['The rest.', 'And more.']) {
    model().script(say(answer));
    expect(await loop().retry()).toMatchObject({ type: 'completed' });
    expect(received()).toEqual(said);
    said.push(`assistant: ${answer}`);
  }
  model().script(say('The end.'));
  loop().continueTurn();
  await loop().settled();
  expect(received()).toEqual(said);
  await send('Second', say('Done.'));
  await loop().settled();
  expect(received()).toEqual([...said, 'assistant: The end.', 'user: Second']);
});

it('a late answer to a stopped turn does not reach the next one, and a withdrawn message leaves no trace', async () => {
  const checking = deferred();
  const checked = deferred();
  let answersOfHook: (() => Promise<void>)[] = [];
  await open(externalHookServices({
    trigger: async (event) => {
      if (event === 'UserPromptSubmit') await answersOfHook.shift()?.();
      return [];
    },
    triggerBlock: async () => undefined,
    fireAndForgetTrigger: async () => [],
  }));
  const asked = deferred();
  const answer = deferred();
  const answered = deferred();
  await send('Old', async () => {
    asked.resolve();
    await answer.promise;
    answered.resolve();
    return say('Too late.');
  });
  await asked.promise;
  model().script(held('next', say('In time.')));
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Withdrawn' }], promptId: 'Withdrawn' });
  await session.rpc.prompt({ input: [{ type: 'text', text: 'New' }], promptId: 'New' });
  expect(loop().cancel({ promptId: 'Withdrawn' })).toBe(true);
  await session.rpc.cancel({});
  await model().hold('next').reached();
  answer.resolve();
  await answered.promise;
  expect(model().request(0).state).toBe('aborted');
  model().hold('next').release();
  await loop().settled();
  expect(received()).toEqual(['user: Old', STOPPED, 'user: New']);
  expect(events('assistant.delta').map(({ delta }) => delta)).toEqual(['In time.']);
  expect(events('turn.step.completed')).toMatchObject([{ turnId: 1, step: 1, llmFirstTokenLatencyMs: expect.any(Number) }]);

  answersOfHook = [() => { checking.resolve(); return checked.promise; }];
  const tooSoon = session.rpc.prompt({ input: [{ type: 'text', text: 'Too soon' }], promptId: 'Too soon' });
  const stoppedTooSoon = expect(tooSoon).rejects.toMatchObject({ name: 'AbortError' });
  await checking.promise;
  await session.rpc.cancel({});
  checked.resolve();
  await stoppedTooSoon;
  await loop().settled();
  await send('Last', say('Done.'));
  await loop().settled();
  expect(received()).toEqual(['user: Old', STOPPED, 'user: New', 'assistant: In time.', 'user: Last']);
  expect(await stops()).toMatchObject([{ turnId: 0, target: 'active' }]);
});

it('stopping a notify-headed turn during turn.starting parks the notification without dropping it and delivers it on the next prompt', async () => {
  await open();
  const entered = deferred();
  const release = deferred();
  const drops: string[] = [];
  const hook = loop().addLoopHook({
    id: 'hold-notify-starting',
    point: 'turn.starting',
    hook: async (event) => {
      if (event.trigger !== 'notify') return;
      entered.resolve();
      await release.promise;
    },
  });
  try {
    const taskOrigin: PromptOrigin = {
      kind: 'task',
      taskId: 'bash-probe',
      status: 'completed',
      notificationId: 'task:bash-probe:completed',
    };
    const handle = loop().notify({
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'background task finished payload' }],
        attributes: { promptId: 'n_task', origin: taskOrigin },
      },
      onDrop: () => drops.push('n_task'),
    });
    await entered.promise;
    expect(await session.rpc.cancel({})).toBe(true);
    release.resolve();
    await loop().settled();

    expect(drops).toEqual([]);
    expect(handle.dropped).toBe(false);
    expect(loop().loop.state.inbox.notify.map((message) => message.attributes?.promptId)).toEqual(['n_task']);
    expect(loop().loop.state.held).toBe(true);
    expect(model().requests('main')).toHaveLength(0);

    await send('Next question', say('Got it.'));
    await loop().settled();
    expect(model().requests('main').at(-1)?.userTextsSinceReply).toEqual([
      'Next question',
      'background task finished payload',
    ]);
    expect(drops).toEqual([]);
    expect(loop().loop.state.inbox.notify).toEqual([]);
  } finally {
    release.resolve();
    hook.dispose();
  }
});

it('targeted cancel with a non-user reason during turn.starting withdraws the prompt without re-queueing or hanging', async () => {
  await open();
  const entered = deferred();
  const release = deferred();
  const hook = loop().addLoopHook({
    id: 'hold-goal-starting',
    point: 'turn.starting',
    hook: async (event) => {
      if (!event.pending.some((item) => item.message.role === 'user' && item.message.attributes?.promptId === 'p_goal')) return;
      entered.resolve();
      await release.promise;
    },
  });
  try {
    const goalOrigin: PromptOrigin = { kind: 'system_trigger', name: 'goal_continuation' };
    void loop().submit({
      role: 'user',
      content: [{ type: 'text', text: 'Continue working towards the goal.' }],
      attributes: { promptId: 'p_goal', origin: goalOrigin },
    });
    await entered.promise;
    expect(loop().cancel({ promptId: 'p_goal' }, abortError('Goal continuation cancelled'))).toBe(true);
    release.resolve();
    await loop().settled();

    expect(loop().promptSnapshot('p_goal')?.state).toBe('cancelled');
    expect(loop().snapshot().queue).toEqual([]);
    expect(model().requests('main')).toHaveLength(0);

    await send('After clear', say('Done.'));
    await loop().settled();
    expect(model().requests('main').at(-1)?.userTextsSinceReply).toEqual(['After clear']);
  } finally {
    release.resolve();
    hook.dispose();
  }
});

it('targeted cancel of a swept-in notify during turn.starting withdraws it without throwing prompt.not_found', async () => {
  await open();
  const entered = deferred();
  const release = deferred();
  const drops: string[] = [];
  const hook = loop().addLoopHook({
    id: 'hold-swept-starting',
    point: 'turn.starting',
    hook: async (event) => {
      if (!event.pending.some((item) => item.message.role === 'user' && item.message.attributes?.promptId === 'user prompt A')) return;
      entered.resolve();
      await release.promise;
    },
  });
  const gate = loop().acquireGate()!;
  try {
    const { ended } = await send('user prompt A', say('reply A'));
    loop().notify({
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'tower inbox wake payload' }],
        attributes: { promptId: 'n_tower', origin: { kind: 'injection', variant: 'tower_inbox_wake' } as PromptOrigin },
      },
      onDrop: () => drops.push('n_tower'),
    });
    gate.dispose();
    await entered.promise;

    expect(loop().cancel({ promptId: 'n_tower' })).toBe(true);
    release.resolve();
    await ended;
    await loop().settled();

    expect(drops).toEqual(['n_tower']);
    expect(model().requests('main')).toHaveLength(1);
    expect(model().requests('main')[0]?.userTextsSinceReply).toEqual(['user prompt A']);
    expect(loop().snapshot().queue).toEqual([]);
  } finally {
    gate.dispose();
    release.resolve();
    hook.dispose();
  }
});

it('reports AgentErrorEvent for a mid-turn step.starting block while an observational turn.starting failure proceeds cleanly', async () => {
  await open();
  const agentErrors: unknown[] = [];
  const endedReasons: string[] = [];
  const errorSub = session.get(IEventBus).subscribe(AgentErrorEvent, (event) => agentErrors.push(event));
  const endedSub = onLoopEvent(session.get(IEventBus), 'turn.ended', (event) => endedReasons.push(turnEndedFactsOf(event).reason));
  const stepGate = loop().addLoopHook({
    id: 'test-block-step-2',
    point: 'step.starting',
    onFailure: 'block',
    hook: (event) => (event.step === 2 ? { blocked: { reason: 'blocked', message: 'stop at step 2' } } : undefined),
  });
  try {
    await send('step-blocked', bash({ command: 'echo one', description: 'first' }));
    await loop().settled();
    expect(endedReasons).toEqual(['failed']);
    expect(agentErrors).toHaveLength(1);
    expect(agentErrors[0]).toMatchObject({ agentId: 'main', message: 'stop at step 2' });
  } finally {
    stepGate.dispose();
  }

  agentErrors.length = 0;
  endedReasons.length = 0;
  const turnGate = loop().addLoopHook({
    id: 'test-fail-turn-starting',
    point: 'turn.starting',
    onFailure: 'block',
    hook: () => {
      throw new Error('gate exploded');
    },
  });
  try {
    const requestsBefore = model().requests('main').length;
    await ask('gate-fail', say('Proceeded.'));
    await loop().settled();
    const lastRequest = model().requests('main').at(-1)!;
    expect(model().requests('main').length).toBe(requestsBefore + 1);
    expect(endedReasons).toEqual(['completed']);
    expect(JSON.stringify(lastRequest.view.messages)).toContain('gate exploded');
    expect(agentErrors).toEqual([]);
  } finally {
    turnGate.dispose();
    errorSub.dispose();
    endedSub.dispose();
  }
});

it('aborts a turn held in message.appending without writing ghost 1.x turn records or projecting a settled v1 turn', async () => {
  await open();
  const gate = deferred();
  const entered = deferred();
  const hook = loop().addLoopHook({
    id: 'test-hold-message-appending',
    point: 'message.appending',
    hook: async () => {
      entered.resolve();
      await gate.promise;
      return undefined;
    },
  });
  try {
    const endedDispatches: unknown[] = [];
    const sub = onLoopEvent(session.get(IEventBus), 'turn.ended', (event) => endedDispatches.push(event));
    const track2 = vi.spyOn(session.get(ITelemetryService), 'track2');

    await session.rpc.prompt({ input: [{ type: 'text', text: 'held-before-append' }], promptId: 'p-esc' });
    await entered.promise;
    expect(loop().snapshot().state).toBe('running');
    loop().cancel();
    gate.resolve();
    await loop().settled();
    sub.dispose();

    const records = (await session.persistedWireRecords()).filter((r) => r.type === 'turn.prompt' || r.type === 'turn.ended');
    expect(records).toEqual([]);
    expect(endedDispatches).toHaveLength(1);
    expect(endedDispatches[0]).toMatchObject({ type: 'turn.ended', outcome: { type: 'aborted' } });
    expect(events('turn.prompt')).toEqual([]);
    expect(events('turn.ended')).toEqual([]);
    expect(track2.mock.calls.filter(([name]) => name === 'turn_started' || name === 'turn_ended')).toEqual([]);

    await ask('after-esc', say('Recovered.'));
    const after = await session.persistedWireRecords();
    expect(after.filter((r) => r.type === 'turn.prompt' && r['promptId'] === 'after-esc')).toHaveLength(1);
    expect(events('turn.ended').at(-1)).toMatchObject({ reason: 'completed' });
  } finally {
    gate.resolve();
    hook.dispose();
  }
});
