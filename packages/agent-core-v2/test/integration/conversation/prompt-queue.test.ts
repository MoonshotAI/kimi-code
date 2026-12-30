import { Readable } from 'node:stream';

import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { deferred, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { bash, batch, held, httpError, reply, say, streamError } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it, vi } from 'vitest';

import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import {
  CoreLoopEvent,
  IAgentFullCompactionService,
  IAgentLoopService,
  IAgentToolExecutorService,
  IEventBus,
  IFileService,
  PromptSteered,
  type PromptOrigin,
  subscribeLegacyTurnEvents,
} from '#/index';

import {
  createCommandRunner,
  execEnvServices,
  externalHookServices,
  openTestAgent,
  permissionModeServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';

const WAIT = { timeout: TIMEOUTS.wait };
const model = useTestkitModel();
let session: TestAgentContext;
/** How each turn ended, as clients hear it. */
let ended: unknown[];

async function close(): Promise<void> {
  const ends = session.allEvents.filter(({ event }) => event === 'core.loop.event').flatMap(({ args }) => {
    const { event } = args as { event: { type: string; turnId: number } };
    return event.type === 'turn.ended' ? [event.turnId] : [];
  });
  await session.dispose();
  expect(ends, 'clients hear the end of each turn once').toEqual([...new Set(ends)]);
}

afterEach(close);

async function open(...inputs: TestAgentInput[]): Promise<void> {
  session = await openTestAgent(permissionModeServices('yolo'), ...inputs, { model: model() });
  await session.restorePersisted();
  ended = [];
  subscribeLegacyTurnEvents(session.get(IEventBus), { agentId: 'main', onEvent: (event) => { if (event.type === 'turn.ended') ended.push(event.reason); } });
}

async function reopen(): Promise<void> {
  const live = session;
  session = await live.resumeFromWire();
  await live.dispose();
}

function heldCommand() {
  const started = deferred();
  const finish = deferred();
  const runner = createCommandRunner('the command ran');
  const services = execEnvServices({
    processRunner: {
      ...runner,
      spawn: async (...args: Parameters<typeof runner.spawn>) => {
        started.resolve();
        await finish.promise;
        return runner.spawn(...args);
      },
    },
  });
  return { services, started: started.promise, finish: finish.resolve };
}

/** Commands named `run-<name>` that end only when told to. */
function backgroundCommands() {
  const codes = new Map<string, ReturnType<typeof deferred<number>>>();
  const runner = createCommandRunner('');
  const codeOf = (args: string) => {
    const name = /run-(\w+)/.exec(args)?.[1] ?? '';
    return codes.get(name) ?? codes.set(name, deferred<number>()).get(name)!;
  };
  const services = execEnvServices({
    processRunner: {
      ...runner,
      spawn: async (...args: Parameters<typeof runner.spawn>) => {
        const code = codeOf(JSON.stringify(args));
        let ended: number | null = null;
        void code.promise.then((value) => { ended = value; });
        return { ...await runner.spawn(...args), get exitCode() { return ended; }, wait: () => code.promise, kill: async () => { code.resolve(143); } };
      },
    },
  });
  return { services, finish: (name: string, code = 0) => { codeOf(`run-${name}`).resolve(code); } };
}

const loop = () => session.get(IAgentLoopService);
const user = (extra: Partial<Extract<PromptOrigin, { kind: 'user' }>> = {}): PromptOrigin => ({ kind: 'user', ...extra });
const text = (value: string): ContentPart => ({ type: 'text', text: value });

function submit(promptId: string, { content = [text(promptId)], origin = user() }: { readonly content?: ContentPart[]; readonly origin?: PromptOrigin } = {}) {
  return loop().submit({ role: 'user', content, attributes: { promptId, origin } });
}

const waiting = () => loop().snapshot().queue.map(({ attributes }) => attributes?.promptId);
const asked = () => model().requests('main').map(({ view }) => view.messages.slice(view.messages.findLastIndex(({ role }) => role !== 'user') + 1).map((message) => message.text));

interface Told {
  readonly promptId?: string;
  readonly promptIds?: readonly string[];
}

function told(kind: string): readonly (Told & Record<string, unknown>)[] {
  return session.allEvents.filter(({ type, event }) => type !== '[wire]' && event === `prompt.${kind}`).map(({ args }) => args as Told & Record<string, unknown>);
}

const review: ContentPart = { type: 'text', text: '<skill>review</skill>', meta: { source: 'skill activation', activationId: 'act-review' } };
const withSkill = user({ skillActivations: [{ activationId: 'act-review', skillName: 'review' }] });

it('messages sent while the model is working are answered one by one, in the order they were sent', async () => {
  const command = heldCommand();
  await open(command.services);
  model().script(bash('sleep', { text: 'On it.' }), say('One.'), say('Two.'), say('Three.'), say('Four.'));
  submit('first');
  await command.started;
  expect(told('submitted')).toMatchObject([{ promptId: 'first', userMessageId: 'first', status: 'running', content: [text('first')], origin: { kind: 'user' } }]);
  expect(told('queued')).toEqual([]);

  submit('second', { origin: user({ clientMetadata: [{ draft: 2 }] }) });
  submit('dropped');
  submit('third', { content: [review, text('third')], origin: withSkill });
  const notice = { kind: 'task', taskId: 'task-1', status: 'completed', notificationId: 'task:task-1:completed' } as const;
  submit('fourth', { origin: notice });
  expect(waiting()).toEqual(['second', 'dropped', 'third', 'fourth']);
  expect(loop().snapshot()).toMatchObject({
    activePromptId: 'first',
    queue: [{ attributes: { promptId: 'second', userMessageId: 'second', origin: { kind: 'user' }, createdAt: expect.stringMatching(/^\d{4}-/) } }, {}, {}, {}],
  });
  expect(told('submitted').slice(1)).toMatchObject([
    { promptId: 'second', status: 'queued', clientMetadata: [{ draft: 2 }] },
    { promptId: 'dropped', status: 'queued' },
    { promptId: 'third', status: 'queued', content: [text('third')] },
    { promptId: 'fourth', status: 'queued', origin: notice },
  ]);
  expect(told('queued')).toMatchObject([
    { promptId: 'second', queueLength: 1, clientMetadata: [{ draft: 2 }] },
    { promptId: 'dropped', queueLength: 2 },
    { promptId: 'third', queueLength: 3, content: [text('third')] },
    { promptId: 'fourth', queueLength: 4 },
  ]);

  expect(loop().cancel({ promptId: 'dropped' })).toBe(true);
  expect(waiting()).toEqual(['second', 'third', 'fourth']);
  expect(told('aborted')).toMatchObject([{ promptId: 'dropped' }]);
  expect(told('started')).toMatchObject([{ promptId: 'first' }]);

  command.finish();
  await loop().settled();
  expect(asked()).toEqual([['first'], [], ['second'], ['<skill>review</skill>third'], ['fourth']]);
  expect(told('started').map(({ promptId }) => promptId)).toEqual(['first', 'second', 'third', 'fourth']);
  expect(told('completed').map(({ promptId, reason }) => [promptId, reason])).toEqual([
    ['first', 'completed'], ['second', 'completed'], ['third', 'completed'], ['fourth', 'completed'],
  ]);
  const progress = session.allEvents.flatMap(({ type, event, args }) => (type !== '[wire]' && ['prompt.started', 'prompt.completed'].includes(event) ? [(args as Told).promptId] : []));
  expect(progress).toEqual(['first', 'first', 'second', 'second', 'third', 'third', 'fourth', 'fourth']);
  expect(ended).toEqual(['completed', 'completed', 'completed', 'completed']);
  expect(loop().snapshot().activePromptId).toBeUndefined();
});

it('messages sent into the running turn reach the model next, ahead of the waiting ones', async () => {
  const command = heldCommand();
  await open(command.services);
  model().script(bash('sleep'), say('All three.'), say('And the last.'));
  submit('active');
  await command.started;
  const attachments = [{ name: 'a.txt', mediaType: 'text/plain', size: 1, path: '/data/a.txt' }];
  submit('one', { content: [text('same words')], origin: user({ clientMetadata: [{ draft: 1 }] }) });
  submit('two', { content: [review, text('same words')], origin: { ...withSkill, attachments } as PromptOrigin });
  submit('last');

  await loop().steer(['two', 'one']);
  const direct = await session.rpc.steer({ input: [text('directly')] });
  expect(direct).toMatchObject({ prompt_id: expect.any(String), state: 'running', steered: true });
  expect(waiting()).toEqual(['last']);
  expect(told('steered')).toMatchObject([
    { activePromptId: 'active', promptIds: ['one'], messageId: 'one', content: [text('same words')] },
    { activePromptId: 'active', promptIds: ['two'], messageId: 'two', content: [text('same words')] },
    { activePromptId: 'active', promptIds: [direct.prompt_id], messageId: direct.prompt_id, content: [text('directly')] },
  ]);
  expect(told('started')).toMatchObject([{ promptId: 'active' }]);

  command.finish();
  await loop().settled();
  expect(asked()).toEqual([['active'], ['same words', '<skill>review</skill>same words', 'directly'], ['last']]);
  const order = ['active', 'one', 'two', direct.prompt_id, 'last'];
  expect(told('started').map(({ promptId }) => promptId)).toEqual(order);
  expect(told('completed').map(({ promptId }) => promptId)).toEqual(order);
  expect(order.map((promptId) => loop().promptSnapshot(promptId)?.state)).toEqual(order.map(() => 'completed'));
  const prompts = (await session.persistedWireRecords()).filter(({ type }) => type === 'turn.prompt');
  expect(prompts.map((record) => [record['promptId'], record['input']])).toEqual([
    ['active', [text('active')]],
    ['one', [text('same words')]],
    ['two', [review, text('same words')]],
    [direct.prompt_id, [text('directly')]],
    ['last', [text('last')]],
  ]);

  await reopen();
  const { history } = await session.rpc.getContext({});
  expect(history.filter(({ role }) => role === 'user')).toMatchObject([
    { id: 'active', origin: { kind: 'user' } },
    { id: 'one', origin: { kind: 'user', clientMetadata: [{ draft: 1 }] }, content: [text('same words')] },
    { id: 'two', origin: { ...withSkill, attachments }, content: [review, text('same words')] },
    { id: direct.prompt_id },
    { id: 'last' },
  ]);
});

it('a message that is no longer waiting cannot be sent into the running turn, and the others keep waiting', async () => {
  const command = heldCommand();
  await open(command.services);
  model().script(bash('sleep'), say('One.'), say('A.'), say('B.'));
  submit('active');
  await command.started;
  submit('a');
  submit('b');

  await expect(loop().steer(['a', 'missing'])).rejects.toMatchObject({ code: 'prompt.not_found' });
  await expect(loop().steer([])).rejects.toMatchObject({ code: 'request.invalid' });
  expect(waiting()).toEqual(['a', 'b']);
  submit('withdrawn');
  const steering = loop().steer(['withdrawn', 'b']);
  expect(loop().cancel({ promptId: 'withdrawn' })).toBe(true);
  await expect(steering).rejects.toMatchObject({ code: 'prompt.not_found' });
  expect(waiting()).toEqual(['a', 'b']);
  expect(told('steered')).toEqual([]);
  command.finish();
  await loop().settled();
  expect(asked()).toEqual([['active'], [], ['a'], ['b']]);
});

it('a message sent into the running turn cuts the answer short, but not a tool call', async () => {
  await open();
  const answering = deferred();
  const calling = deferred();
  const interrupted: unknown[] = [];
  subscribeLegacyTurnEvents(session.get(IEventBus), {
    agentId: 'main',
    onEvent: (event) => {
      if (event.type === 'assistant.delta') answering.resolve();
      if (event.type === 'tool.call.delta') calling.resolve();
      if (event.type === 'turn.step.interrupted') interrupted.push(event.reason);
    },
  });
  model().script(held('answer', reply(say('So far'), say(' and the rest')), 1), held('call', bash('git status'), 1), say('Done.'));
  submit('active');
  await answering.promise;
  await session.rpc.steer({ input: [text('change of plan')] });
  await calling.promise;
  expect(asked()[1]).toEqual(['change of plan']);
  expect(model().request(1).texts('assistant')).toEqual(['So far']);

  const { id, acceptedAs } = loop().sendNow({ role: 'user', content: [text('and one more')], attributes: {} });
  expect(acceptedAs).toBe('steer');
  expect(told('steered').at(-1)).toMatchObject({ promptIds: [id] });
  model().hold('call').release();
  await loop().settled();
  expect(model().requests('main').map(({ state }) => state)).toEqual(['aborted', 'finished', 'finished']);
  expect(asked()[2]).toEqual(['and one more']);
  expect(told('completed').at(-1)).toMatchObject({ promptId: id, reason: 'completed' });
  expect(interrupted).toEqual(['steered']);
  const steps = (await session.persistedWireRecords()).flatMap(({ type, event }) => (type === 'context.append_loop_event' && (event as { type: string }).type === 'step.end' ? [event] : []));
  expect(steps).toMatchObject([{ finishReason: 'interrupted' }, { finishReason: 'tool_use' }, { finishReason: 'end_turn' }]);
});

it.each(['user steer', 'background notify'] as const)('%s during a tool call passes core prompt.notified through and uses the shared steer channel', async (kind) => {
  const command = heldCommand();
  await open(command.services);
  const bus = session.get(IEventBus);
  const coreEvents: Array<{ type: string; promptId?: string }> = [];
  const steered: PromptSteered[] = [];
  const subscription = bus.subscribe(CoreLoopEvent, ({ event }) => {
    if (event.type === 'prompt.notified') coreEvents.push({ type: event.type, promptId: event.message.attributes?.promptId });
    else if (event.type === 'prompt.steered') coreEvents.push({ type: event.type, promptId: event.promptIds[0] });
  });
  bus.subscribe(PromptSteered, (event) => steered.push(event));
  let steerSignal: AbortSignal | undefined;
  session.get(IAgentToolExecutorService).registerHook({
    starting: (context) => {
      if (context.call.name === 'Bash') steerSignal = context.context.steerSignal;
    },
  });
  model().script(bash('sleep'), say('Done.'));
  submit('active');
  await command.started;
  expect(loop().snapshot().turn).toMatchObject({ step: 1, phase: 'tool_call' });
  expect(steerSignal?.aborted).toBe(false);

  const messageText = kind === 'user steer' ? 'Change of plan.' : 'The build completed.';
  const content = [text(messageText)];
  const origin: PromptOrigin = kind === 'user steer'
    ? user()
    : { kind: 'task', taskId: 'task-1', status: 'completed', notificationId: 'task:task-1:completed' };
  const input = { role: 'user' as const, content, attributes: { promptId: 'incoming', origin } };
  const { id } = kind === 'user steer' ? loop().sendNow(input) : loop().notify(input);

  expect(id).toBe('incoming');
  expect(coreEvents).toEqual([{ type: 'prompt.notified', promptId: id }]);
  expect(steered).toMatchObject([{ activePromptId: 'active', promptIds: [id], messageId: id, content }]);
  expect(steerSignal?.aborted).toBe(true);
  expect(loop().promptSnapshot(id)?.state).toBe('steered');

  command.finish();
  await loop().settled();
  expect(asked()).toEqual([['active'], [messageText]]);
  expect(loop().promptSnapshot(id)?.state).toBe('completed');
  expect((await session.persistedWireRecords()).filter(({ type }) => type === 'prompt.steered')).toMatchObject([
    { activePromptId: 'active', promptIds: [id], messageId: id, content },
  ]);
  subscription.dispose();
});

it('stopping the turn keeps the messages the model has not seen yet', async () => {
  const command = heldCommand();
  await open(command.services);
  model().script(bash('sleep'), held('both', say('Both.')), say('Later.'));
  submit('active');
  await command.started;
  submit('one');
  submit('two');
  await loop().steer(['one', 'two']);
  expect(loop().cancel()).toBe(true);
  expect(loop().cancel()).toBe(true);
  command.finish();
  await model().hold('both').reached();
  expect(asked()[1]).toEqual([expect.stringContaining('interrupted by the user'), 'one', 'two']);
  expect(told('aborted')).toMatchObject([{ promptId: 'active' }]);

  submit('later');
  expect(loop().cancel()).toBe(true);
  await loop().settled();
  expect(asked()[2]?.at(-1)).toBe('later');
  expect(told('aborted').at(-1)).toMatchObject({ promptId: 'two' });
  expect(told('completed').at(-1)).toMatchObject({ promptId: 'later', reason: 'completed' });

  model().script(held('long', say('Never finished.')));
  submit('long one');
  await model().hold('long').reached();
  expect(() => loop().cancel({ promptId: 'later' })).toThrow(expect.objectContaining({ code: 'prompt.not_found' }));
  submit('a waiting skill', { origin: { kind: 'skill_activation', activationId: '1', skillName: 'review', trigger: 'user-slash' } });
  expect(loop().cancel()).toBe(true);
  await loop().settled();
  expect(told('aborted').slice(-2)).toMatchObject([{ promptId: 'a waiting skill' }, { promptId: 'long one' }]);
  expect(model().requests('main')).toHaveLength(4);
  expect(ended).toEqual(['cancelled', 'completed', 'cancelled', 'completed', 'cancelled']);
  const records = await session.persistedWireRecords();
  expect(records.filter(({ type }) => type === 'turn.prompt').map((record) => [record['promptId'], record['turnId']])).toEqual([['active', 0], ['one', 1], ['two', 2], ['later', 3], ['long one', 4]]);
  expect(records.filter(({ type, target }) => type === 'turn.cancel' && target === 'active').map((record) => record['turnId'])).toEqual([0, 2, 4]);
});

it('a message the prompt hook refuses never reaches the model', async () => {
  const checking = deferred();
  const checked = deferred();
  const checks = [
    async () => [{ action: 'block' as const, reason: 'Not now.' }],
    async () => [{ action: 'block' as const, reason: 'Not now.' }],
    async () => {
      checking.resolve();
      await checked.promise;
      return [{ action: 'allow' as const, message: 'from the hook' }];
    },
  ];
  await open(externalHookServices({
    trigger: async (event) => (event === 'UserPromptSubmit' ? checks.shift()?.() : undefined) ?? [],
    triggerBlock: async () => undefined,
    fireAndForgetTrigger: async () => [],
  }));
  submit('refused', { content: [text('<system>Image compressed to fit model limits: 800x600</system>look at this')] });
  await loop().settled();
  const direct = await session.rpc.steer({ input: [text('refused too')] });
  expect(direct).toMatchObject({ prompt_id: expect.any(String), steered: false });
  await loop().settled();
  expect(told('completed').map(({ promptId, reason }) => [promptId, reason])).toEqual([['refused', 'blocked'], [direct.prompt_id, 'blocked']]);

  model().script(say('Done.'));
  submit('checked', { content: [review, text('checked')], origin: withSkill });
  await checking.promise;
  expect(waiting()).toEqual(['checked']);
  expect(loop().snapshot().activePromptId).toBeUndefined();
  checked.resolve();
  await loop().settled();
  expect(waiting()).toEqual([]);
  expect(asked()).toHaveLength(1);
  expect(asked()[0]!.join('')).toMatch(/from the hook[^]*<skill>review<\/skill>checked$/);
  expect(model().request(0).rawBody).not.toMatch(/look at this|refused too|Image compressed/);
});

it('a message the prompt hook refuses ends once and leaves nothing behind', async () => {
  await open(externalHookServices({
    trigger: async (event, args) => (event === 'UserPromptSubmit' && JSON.stringify(args?.matcherValue).includes('refused') ? [{ action: 'block' as const, reason: 'Not now.' }] : []),
    triggerBlock: async () => undefined,
    fireAndForgetTrigger: async () => [],
  }));
  const put = vi.spyOn(session.get(ISessionMediaStore), 'put');
  submit('refused', { content: [text('a'.repeat(25_000) + 'refused' + 'b'.repeat(25_000))] });
  submit('kept');
  model().script(held('answer', say('Fine.')));
  await model().hold('answer').reached();
  expect(asked()).toEqual([['kept']]);
  expect(put).not.toHaveBeenCalled();
  expect(loop().cancel({ turnId: loop().snapshot().activeTurnId! - 1 })).toBe(false);
  model().hold('answer').release();
  await loop().settled();
  expect(told('started').map(({ promptId }) => promptId)).toEqual(['kept']);
  expect(told('completed').map(({ promptId, reason }) => [promptId, reason])).toEqual([['refused', 'blocked'], ['kept', 'completed']]);
  expect(told('aborted')).toEqual([]);
  for (const promptId of ['refused', 'kept']) expect(() => loop().cancel({ promptId })).toThrow(expect.objectContaining({ code: 'prompt.not_found' }));
  const records = await session.persistedWireRecords();
  expect(records.filter(({ type }) => type === 'turn.ended')).toMatchObject([{ reason: 'blocked', promptIds: ['refused'], error: { message: 'Not now.' } }, { turnId: 1, reason: 'completed' }]);
  expect(records.filter(({ type }) => type === 'turn.prompt')).toMatchObject([{ turnId: 1, promptId: 'kept' }]);

  submit('refused again');
  await loop().settled();
  expect(ended).toEqual(['blocked', 'completed', 'blocked']);

  await reopen();
  expect((await session.rpc.getContext({})).history.filter(({ role }) => role === 'user')).toMatchObject([{ id: 'kept' }]);
  model().script(say('Still here.'));
  submit('after');
  await loop().settled();
  expect((await session.persistedWireRecords()).filter(({ type }) => type === 'turn.prompt').at(-1)).toMatchObject({ turnId: 3, promptId: 'after' });
});

// Tower mode takes back its inbox notice this way when the user leaves the mode while the model is busy.
it('a notice taken back before the model saw it is never sent, and one the model saw stays', async () => {
  await open();
  const heard: string[] = [];
  const notice = (id: string) => loop().notify({
    message: { role: 'user', id, content: [text(id)], origin: { kind: 'injection', variant: 'tower_inbox_wake' } },
    onConsume: () => heard.push(`${id} seen`),
    onDrop: () => heard.push(`${id} taken back`),
  });
  model().script(held('answer', say('Answer.')), say('Read it.'));
  submit('active');
  await model().hold('answer').reached();
  const [first, second] = [notice('first notice'), notice('second notice')];
  first.drop();
  first.drop();
  expect([first.dropped, second.dropped]).toEqual([true, false]);
  model().hold('answer').release();
  await loop().settled();
  second.drop();
  expect(second.dropped).toBe(false);
  expect(asked()).toEqual([['active'], ['second notice']]);
  expect(heard).toEqual(['first notice taken back', 'second notice seen']);
  expect(told('aborted')).toMatchObject([{ promptId: 'first notice' }]);
});

it('saves long input in full and commits a Unicode-safe excerpt that survives resume', async () => {
  await open();
  model().script(say('Done.'));
  const head = '先'.repeat(1_999);
  const tail = '后'.repeat(1_999);
  const input = head + '🚀' + 'x'.repeat(45_999) + '🚀' + tail;
  await session.rpc.prompt({ input: [text(input), text('compare these')] });
  await loop().settled();

  const excerpt = asked()[0]![0]!;
  const path = excerpt.match(/kimi-file:\/\/f_\w+/)?.[0];
  expect(path).toBeDefined();
  expect(excerpt).toContain(`${head}\n[User input excerpt. 46003 characters omitted. Use Read on ${path} for the full text.]\n${tail}`);
  expect(excerpt).toContain('compare these');
  await reopen();
  expect(session.context.history()[0]?.content).toMatchObject([text(expect.stringContaining(path!)), text('compare these')]);
  const saved = await session.get(ISessionMediaStore).get(path!);
  expect(Buffer.from(saved!.bytes).toString()).toBe(input);
});

it('applies the same long input limit to queued and steered prompts, excluding skills and notifications', async () => {
  await open();
  const inline = 'a'.repeat(50_000);
  const long = inline + 'b';
  const skill = { ...review, text: long };
  model().script(held('answer', say('First.')), say('Steered.'), say('Queued.'), say('Notice.'));
  submit('active', { content: [text(inline)] });
  await model().hold('answer').reached();
  submit('queued', { content: [skill, text(long)], origin: withSkill });
  await session.rpc.steer({ input: [text(long)] });
  model().hold('answer').release();
  await loop().settled();
  submit('notice', { content: [text(long)], origin: { kind: 'injection', variant: 'tower_inbox_wake' } });
  await loop().settled();

  const requests = asked();
  expect(requests[0]).toEqual([inline]);
  expect(requests[1]?.at(-1)).toContain('Use Read on kimi-file://');
  expect(requests[2]?.[0]).toContain(long);
  expect(requests[2]?.[0]).toContain('Use Read on kimi-file://');
  expect(requests[3]).toEqual([long]);
});

it('rejects long input if the attachment cannot be saved and never replays it', async () => {
  await open();
  const put = vi.spyOn(session.get(ISessionMediaStore), 'put').mockRejectedValueOnce(new Error('disk full'));
  model().script(say('Sent.'));
  submit('failed', { content: [text('x'.repeat(50_001))] });
  await loop().settled();
  expect(ended).toEqual(['failed']);
  expect((await session.persistedWireRecords()).filter(({ type }) => type === 'turn.ended')).toMatchObject([
    { reason: 'failed', promptIds: ['failed'], error: { message: 'Input not sent. Could not save the message.' } },
  ]);
  expect(asked()).toEqual([]);
  expect(session.context.history()).toEqual([]);
  submit('retry');
  await loop().settled();
  expect(asked()).toEqual([['retry']]);
  expect(put).toHaveBeenCalledOnce();
});

it('does not replay a steered long input after a failed attachment write', async () => {
  await open();
  const put = vi.spyOn(session.get(ISessionMediaStore), 'put').mockRejectedValueOnce(new Error('disk full'));
  model().script(held('answer', say('First.')), say('Retry.'));
  submit('active');
  await model().hold('answer').reached();
  const { prompt_id } = await session.rpc.steer({ input: [text('x'.repeat(50_001))] });
  model().hold('answer').release();
  await loop().settled();
  expect(asked()).toHaveLength(1);
  expect(loop().promptSnapshot(prompt_id)?.state).toBe('cancelled');
  submit('retry');
  await loop().settled();
  expect(asked().at(-1)?.at(-1)).toBe('retry');
  expect(put).toHaveBeenCalledOnce();
});

it('images are checked against what the model accepts, also in messages sent into the running turn', async () => {
  const command = heldCommand();
  await open(command.services);
  session.configure({ modelCapabilities: { image_in: true, video_in: false, tool_use: true, thinking: false, maxContextSize: 1_000_000 } });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const file = await session.get(IFileService).save(Readable.from([png]), 'pic.png', { mimeType: 'image/png' });
  const image = (url: string): ContentPart => ({ type: 'image_url', imageUrl: { url } });
  const data = (type: string, bytes: Buffer) => image(`data:${type};base64,${bytes.toString('base64')}`);
  const heic = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
  model().script(bash('sleep'), say('Seen.'));
  submit('active', { content: [data('image/heic', heic), data('image/x-icon', Buffer.from([1, 2, 3]))] });
  await command.started;
  submit('steered', { content: [data('image/x-icon', Buffer.from([4, 5, 6])), image(`kimi-file://${file.id}`)] });
  await loop().steer(['steered']);
  command.finish();
  await loop().settled();
  const omitted = { type: 'text', text: expect.stringContaining('[Image omitted: unsupported image format image/x-icon.') };
  const sent = { type: 'image', url: expect.stringMatching(/^ms:/) };
  expect(model().requests('main').at(-1)!.view.messages.filter(({ role }) => role === 'user').map(({ parts }) => parts)).toMatchObject([
    [sent, omitted],
    [omitted, { type: 'text', text: '<image name="pic.png">' }, sent, { type: 'text', text: '</image>' }],
  ]);
  expect(model().uploads()).toHaveLength(2);

  const files = session.get(IFileService);
  const readFile = files.get.bind(files);
  const reading = deferred();
  const read = deferred();
  vi.spyOn(files, 'get').mockImplementationOnce(async (id) => {
    reading.resolve();
    await read.promise;
    return readFile(id);
  });
  model().script(held('answer', say('One.')), held('next answer', say('Two.')), say('Seen that too.'));
  submit('running');
  await model().hold('answer').reached();
  submit('next');
  submit('late', { content: [image(`kimi-file://${file.id}`)] });
  const steering = loop().steer(['late']);
  await reading.promise;
  model().hold('answer').release();
  await model().hold('next answer').reached();
  read.resolve();
  await expect(steering).rejects.toMatchObject({ code: 'prompt.not_found' });
  expect(waiting()).toEqual(['late']);
  model().hold('next answer').release();
  await loop().settled();
  expect(told('completed').map(({ promptId }) => promptId).slice(-3)).toEqual(['running', 'next', 'late']);
});

const inBackground = (name: string, timeout?: number) => bash({ command: `run-${name}`, description: name, run_in_background: true, timeout });
/** What the model heard about background commands: which one, and how it ended. */
const heardOf = () => model().requests('main').at(-1)!.texts('user').flatMap((message) => [...message.matchAll(/^(\w+) (completed|failed|killed|timed out)/gm)].map(([, name, status]) => `${name} ${status}`));

it('each finished background command is reported to the model once, and no message is lost over it', async () => {
  const commands = backgroundCommands();
  await open(commands.services);
  model().script(batch(inBackground('build'), inBackground('lint'), inBackground('serve'), inBackground('docs')), say('Started.'));
  submit('start');
  await loop().settled();
  expect(session.allEvents.filter(({ type, event }) => type !== '[wire]' && event === 'task.started').map(({ args }) => args)).toMatchObject(['build', 'lint', 'serve', 'docs'].map((description) => ({ info: { description, status: 'running' } })));

  model().script(held('answer', say('Answer.')), say('The build failed.'));
  submit('active');
  await model().hold('answer').reached();
  submit('a');
  submit('b');
  commands.finish('build', 1);
  await expect.poll(async () => (await session.rpc.getTasks({ activeOnly: true })).length, WAIT).toBe(3);
  model().hold('answer').release();
  await loop().settled();
  expect(heardOf()).toEqual(['build failed']);
  expect(asked().flat().filter((message) => !message.startsWith('<'))).toEqual(['start', 'active', 'a', 'b']);
  expect(told('completed').map(({ promptId, reason }) => [promptId, reason]).slice(0, 4)).toEqual([['start', 'completed'], ['active', 'completed'], ['a', 'completed'], ['b', 'completed']]);

  model().script(say('Lint is clean.'));
  commands.finish('lint');
  await expect.poll(() => model().requests('main').length, WAIT).toBe(5);
  await loop().settled();
  expect(heardOf()).toEqual(['build failed', 'lint completed']);
  const [lint] = told('started').filter(({ promptId }) => promptId?.startsWith('task:') && promptId.endsWith(':completed'));
  for (const kind of ['submitted', 'started', 'completed']) expect(told(kind).filter(({ promptId }) => promptId === lint?.promptId)).toHaveLength(1);

  await session.rpc.undoHistory({ count: 1 });
  model().expectCacheBreak('the last message was taken back', { at: 'history' });
  model().script(say('It stopped.'));
  commands.finish('serve', 2);
  await expect.poll(() => model().requests('main').length, WAIT).toBe(6);
  await loop().settled();
  expect(heardOf()).toEqual(['serve failed']);

  model().script(inBackground('watch', 1), say('Watching.'), say('It took too long.'));
  submit('watch it');
  await expect.poll(() => model().requests('main').length, WAIT).toBe(9);
  await loop().settled();
  expect(heardOf()).toEqual(['serve failed', 'watch timed out']);

  model().script(held('stopped answer', say('Never finished.')), held('next answer', say('Never finished either.')), say('Docs are built.'));
  submit('stop here');
  await model().hold('stopped answer').reached();
  submit('next');
  expect(loop().cancel()).toBe(true);
  await model().hold('next answer').reached();
  const reports = () => told('submitted').filter(({ promptId }) => promptId?.startsWith('task:')).length;
  const reported = reports();
  commands.finish('docs');
  await expect.poll(reports, WAIT).toBe(reported + 1);
  expect(loop().cancel()).toBe(true);
  await loop().settled();
  expect(model().requests('main')).toHaveLength(11);
  submit('and the docs?');
  await loop().settled();
  expect(heardOf()).toEqual(['serve failed', 'watch timed out', 'docs completed']);
  expect(session.allEvents.filter(({ type, event }) => type !== '[wire]' && event === 'task.terminated').map(({ args }) => args)).toMatchObject([
    { info: { description: 'build', status: 'failed' } }, { info: { description: 'lint', status: 'completed' } }, { info: { description: 'serve', status: 'failed' } },
    { info: { description: 'watch', status: 'timed_out' } }, { info: { description: 'docs', status: 'completed' } },
  ]);
});

it('a background command finishing during a running turn passes core prompt.notified through and records prompt.steered', async () => {
  const commands = backgroundCommands();
  await open(commands.services);
  model().script(inBackground('build'), say('Started.'));
  submit('start');
  await loop().settled();
  const [task] = await session.rpc.getTasks({ activeOnly: true });
  const noticeId = `task:${task!.taskId}:completed`;

  const coreEvents: Array<{ type: string; promptId?: string }> = [];
  const subscription = session.get(IEventBus).subscribe(CoreLoopEvent, ({ event }) => {
    if (event.type === 'prompt.notified') coreEvents.push({ type: event.type, promptId: event.message.attributes?.promptId });
    else if (event.type === 'prompt.steered') coreEvents.push({ type: event.type, promptId: event.promptIds[0] });
  });
  model().script(held('answer', say('Working.')), say('The build is done.'));
  submit('active');
  await model().hold('answer').reached();
  expect(loop().snapshot().turn?.step).toBe(1);

  commands.finish('build', 0);
  await expect.poll(() => loop().promptSnapshot(noticeId)?.state, WAIT).toBe('steered');
  expect(coreEvents).toEqual([{ type: 'prompt.notified', promptId: noticeId }]);
  expect(told('steered').filter(({ promptIds }) => promptIds?.includes(noticeId))).toMatchObject([
    { activePromptId: 'active', promptIds: [noticeId], messageId: noticeId },
  ]);

  model().hold('answer').release();
  await loop().settled();
  expect(heardOf()).toEqual(['build completed']);
  expect(loop().promptSnapshot(noticeId)?.state).toBe('completed');
  expect((await session.persistedWireRecords()).filter(({ type }) => type === 'prompt.steered')).toMatchObject([
    { activePromptId: 'active', promptIds: [noticeId], messageId: noticeId },
  ]);
  subscription.dispose();
});

it('a command that ends during a summary is reported after the messages sent meanwhile, and later ones together with the next message', async () => {
  const commands = backgroundCommands();
  await open(commands.services);
  model().script(batch(inBackground('lint'), inBackground('docs')), say('Started.'));
  submit('start');
  await loop().settled();

  model().lane('compaction').script(held('summary', say('They started two commands.')));
  model().script(say('Lint passed.'), say('Hello.'));
  await session.rpc.beginCompaction({});
  await model().hold('summary').reached();
  submit('hi');
  commands.finish('lint');
  await expect.poll(async () => (await session.rpc.getTasks({ activeOnly: true })).length, WAIT).toBe(1);
  model().hold('summary').release();
  await loop().settled();
  expect(asked().at(-2)).toContain('hi');
  expect(asked().at(-1)).toEqual([expect.stringContaining('lint completed')]);

  model().script(held('answer', say('Answer.')), say('The docs are done too.'));
  submit('running');
  await model().hold('answer').reached();
  submit('next');
  const reports = () => told('submitted').filter(({ promptId }) => promptId?.startsWith('task:')).length;
  const reported = reports();
  commands.finish('docs');
  await expect.poll(reports, WAIT).toBe(reported + 1);
  model().hold('answer').release();
  await loop().settled();
  expect(asked().at(-1)).toEqual(['next', expect.stringContaining('docs completed')]);
});

it('messages sent while the last one is taken back or the conversation is summarized wait until that is done', async () => {
  await open();
  for (const name of ['one', 'two', 'three']) {
    model().script(say(`Answer to ${name}.`));
    submit(name);
    await loop().settled();
  }
  await session.rpc.createGoal({ objective: 'ship' });
  await session.rpc.cancelGoal({});
  await loop().settled();

  const watching = session.get(IEventBus).subscribe(({ type }) => {
    if (type !== 'context.undone') return;
    watching.dispose();
    expect(submit('withdrawn').acceptedAs).toBe('queue');
    submit('instead of three');
    expect(loop().snapshot()).toMatchObject({ state: 'idle', paused: true, hasPendingRequests: true });
    expect(loop().cancel({ promptId: 'withdrawn' })).toBe(true);
  });
  model().expectCacheBreak('the last message was taken back', { at: 'history' });
  model().script(say('Halfway.'), say('Instead.'));
  const undone = session.rpc.undoHistory({ count: 1 });
  for (let i = 0; i < 100 && !loop().snapshot().paused; i++) await Promise.resolve();
  expect(submit('sent halfway').acceptedAs).toBe('queue');
  await undone;
  await loop().settled();
  expect(asked().slice(-2)).toEqual([[expect.stringContaining('cancelled the current goal'), 'sent halfway'], ['instead of three']]);

  model().lane('compaction').script(held('summary', say('They counted to two.')), held('second summary', say('Never used.')));
  model().script(say('A.'), say('C.'), held('busy', say('Not finished.')), say('D.'));
  await session.rpc.beginCompaction({});
  await model().hold('summary').reached();
  expect(loop().snapshot()).toMatchObject({ state: 'idle', hasPendingRequests: true });
  for (const name of ['a', 'b', 'c']) expect(submit(name).acceptedAs).toBe('queue');
  await expect(loop().steer(['a'])).rejects.toMatchObject({ code: 'prompt.not_found' });
  expect(loop().cancel({ promptId: 'b' })).toBe(true);
  expect(waiting()).toEqual(['a', 'c']);
  expect(told('started').map(({ promptId }) => promptId)).toEqual(['one', 'two', 'three', 'sent halfway', 'instead of three']);
  model().hold('summary').release();
  await loop().settled();
  expect(model().requests('main').at(-2)!.view.messages.some(({ text }) => text.includes('They counted to two.'))).toBe(true);
  expect(asked().at(-2)!.at(-1)).toBe('a');
  expect(asked().at(-1)).toEqual(['c']);

  submit('busy');
  await model().hold('busy').reached();
  model().expectCacheBreak('the message nobody answered is kept out of the summary', { at: 'history' });
  expect(session.get(IAgentFullCompactionService).submitManual()).toMatchObject({ acceptedAs: 'queue' });
  expect(loop().cancel()).toBe(true);
  await model().hold('second summary').reached();
  submit('d');
  expect(loop().cancel()).toBe(true);
  await expect.poll(() => asked().at(-1)?.at(-1), WAIT).toBe('d');
  await loop().settled();
  expect(told('aborted').map(({ promptId }) => promptId)).toEqual(['withdrawn', 'b', 'busy']);
  const turns = (await session.persistedWireRecords()).filter(({ type }) => type === 'turn.prompt').map((record) => record['turnId']);
  expect(turns).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

it('when clients hear that a message is done, its approval and swarm mode are over', async () => {
  await open(permissionModeServices('manual'));
  await session.rpc.enterSwarm({ trigger: 'task' });
  model().script(bash('make'));
  submit('ask me');
  await session.untilApprovalRequest();
  expect(loop().cancel()).toBe(true);
  await loop().settled();
  const over = ['interaction.resolved', 'swarm_mode.exit', 'prompt.aborted'];
  const saved = session.allEvents.flatMap(({ type, event }) => (type === '[wire]' && over.includes(event) ? [event] : []));
  expect(saved.toSorted()).toEqual(over.toSorted());
  expect(saved.at(-1)).toBe('prompt.aborted');
});

it('when the conversation is too long and cannot be summarized, the user hears why, and the next message tries again', async () => {
  await open({ initialConfig: { loopControl: { maxAttemptsPerStep: 1 } } });
  model().script(streamError(say('Half an answer')), httpError(400, { message: 'Context length exceeded' }), say('It fits now.'));
  model().lane('compaction').script(httpError(400, { message: 'No summary yet.' }), httpError(400, { message: 'No summary today.' }), say('They asked twice.'));
  const messages = ['question', 'too long', 'still too long', 'and now'];
  for (const promptId of messages) submit(promptId);
  await loop().settled();
  expect(told('completed').map(({ promptId }) => promptId)).toEqual(messages);
  expect(ended).toEqual(['failed', 'failed', 'failed', 'completed']);
  expect(session.allEvents.filter(({ type, event }) => type === '[rpc]' && event === 'error').map(({ args }) => args).slice(1)).toMatchObject([
    { code: 'compaction.failed', message: expect.stringContaining('No summary yet.') },
    { code: 'compaction.failed', message: expect.stringContaining('No summary today.') },
  ]);
  expect(model().requests('main').at(-1)!.texts('user').join('\n')).toMatch(/They asked twice\.[^]*and now$/);
});
