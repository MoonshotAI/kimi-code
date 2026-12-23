import { Readable } from 'node:stream';

import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { bash, held, reply, say } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it } from 'vitest';

import type { PromptOrigin } from '#/agent/contextMemory/types';
import { subscribeLegacyTurnEvents } from '#/agent/loop/legacyTurnEventProjector';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IEventBus } from '#/app/event/eventBus';
import { IFileService } from '#/app/file/fileService';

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

const model = useTestkitModel();
let session: TestAgentContext;

afterEach(() => session.dispose());

async function open(...inputs: TestAgentInput[]): Promise<void> {
  session = await openTestAgent(permissionModeServices('yolo'), ...inputs, { model: model() });
  await session.restorePersisted();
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
  model().script(bash('sleep'), say('One.'), say('Two.'), say('Three.'), say('Four.'));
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
  const prompts = (await session.persistedWireRecords()).filter(({ type }) => type === 'turn.prompt');
  expect(prompts.map((record) => [record['promptId'], record['input']])).toEqual([
    ['active', [text('active')]],
    ['one', [text('same words')]],
    ['two', [review, text('same words')]],
    [direct.prompt_id, [text('directly')]],
    ['last', [text('last')]],
  ]);

  const live = session;
  session = await live.resumeFromWire();
  await live.dispose();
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

  const { id } = loop().sendNow({ role: 'user', content: [text('and one more')], attributes: {} });
  expect(told('steered').at(-1)).toMatchObject({ promptIds: [id] });
  model().hold('call').release();
  await loop().settled();
  expect(model().requests('main').map(({ state }) => state)).toEqual(['aborted', 'finished', 'finished']);
  expect(asked()[2]).toEqual(['and one more']);
  expect(told('completed').at(-1)).toMatchObject({ promptId: id, reason: 'completed' });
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
});
