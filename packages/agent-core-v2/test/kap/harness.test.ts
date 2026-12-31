import { testEnv, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import {
  createHarness,
  createSession,
  getSession,
  listPrompts,
  submitPrompt,
  type Harness,
  type HarnessOptions,
} from '#/index';
import type { ConversationMessage, ConversationTurn } from '#/kap/protocol/conversation';
import { ErrorCode } from '#/kap/protocol/error-codes';

import { stubClientIdentity } from '../app/bootstrap/stubs';

interface HarnessFixtures {
  readonly options: HarnessOptions;
  readonly harness: Harness;
}

const test = base.extend<HomeFixtures & ModelFixtures & HarnessFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  options: async ({ testHome, model }, use) => {
    await model.listen();
    await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model), promptPrediction: { enabled: false } });
    await use({
      homeDir: testHome.dataDir,
      osHomeDir: testHome.home,
      cwd: testHome.workspace,
      clientIdentity: stubClientIdentity,
      env: testEnv({ set: { HOME: testHome.home } }),
    });
  },
  harness: async ({ options }, use) => {
    const harness = await createHarness(options);
    await use(harness);
    await harness.close();
  },
});

const hi = { content: [{ type: 'text' as const, text: 'hi' }] };

function collect(): { readonly messages: ConversationMessage[]; readonly listener: (message: ConversationMessage) => void } {
  const messages: ConversationMessage[] = [];
  return { messages, listener: (message) => messages.push(message) };
}

function ended(messages: readonly ConversationMessage[]): boolean {
  return messages.some((message) => message.type === 'turn.ended');
}

function replyOf(turn: ConversationTurn | undefined): string | undefined {
  const reply = turn?.items.find((item) => item.type === 'assistant_message');
  return reply?.type === 'assistant_message' ? reply.text : undefined;
}

test('a subscriber that joined before the prompt sees the whole turn from its start', async ({ harness, model, testHome }) => {
  const session = await createSession(harness.context, { workspace_root: testHome.workspace });
  const { messages, listener } = collect();
  await harness.subscribe({ session_id: session.id }, listener);
  expect(messages.map((message) => message.type)).toEqual(['turns']);
  expect(messages[0]).toMatchObject({ session_id: session.id, agent_id: 'main', turns: [], has_more: false });

  model.script(say(['Hel', 'lo']));
  await submitPrompt(harness.context, { session_id: session.id, prompt_id: 'prompt-1' }, hi);
  await expect.poll(() => ended(messages)).toBe(true);

  const live = messages.slice(1);
  expect(live[0]?.type).toBe('turn.started');
  expect(live.at(-1)?.type).toBe('turn.ended');
  const opener = live.find((message) => message.type === 'item.ended' && message.item.type === 'user_message');
  expect(opener).toMatchObject({ item: { text: 'hi', prompt_ids: ['prompt-1'] } });
  const replyIds = new Set<string>();
  const streamed = live.flatMap((message) => {
    if (message.type === 'item.started' && message.item.type === 'assistant_message') {
      replyIds.add(message.item.item_id);
      return [message.item.text];
    }
    const ofReply = message.type === 'item.delta' && message.field === 'text' && replyIds.has(message.item_id);
    return ofReply ? [message.delta] : [];
  });
  expect(streamed.join('')).toBe('Hello');
  expect(await listPrompts(harness.context, { session_id: session.id })).toEqual({ active: null, queued: [] });
});

test('a subscriber that joins after the turn gets it as its first page', async ({ harness, model, testHome }) => {
  const session = await createSession(harness.context, { workspace_root: testHome.workspace });
  const first = collect();
  await harness.subscribe({ session_id: session.id }, first.listener);
  model.script(say('Hello'));
  await submitPrompt(harness.context, { session_id: session.id, prompt_id: 'prompt-1' }, hi);
  await expect.poll(() => ended(first.messages)).toBe(true);

  const late = collect();
  await harness.subscribe({ session_id: session.id }, late.listener);

  expect(late.messages.map((message) => message.type)).toEqual(['turns']);
  const page = late.messages[0];
  expect(page?.type === 'turns' ? page.turns.map(replyOf) : undefined).toEqual(['Hello']);
});

test('a subscription that was dropped receives nothing more', async ({ harness, model, testHome }) => {
  const session = await createSession(harness.context, { workspace_root: testHome.workspace });
  const kept = collect();
  const dropped = collect();
  await harness.subscribe({ session_id: session.id }, kept.listener);
  const subscription = await harness.subscribe({ session_id: session.id }, dropped.listener);
  subscription.dispose();

  model.script(say('Hello'));
  await submitPrompt(harness.context, { session_id: session.id, prompt_id: 'prompt-1' }, hi);
  await expect.poll(() => ended(kept.messages)).toBe(true);

  expect(dropped.messages.map((message) => message.type)).toEqual(['turns']);
});

test('subscribing to a session that does not exist reports the failure as a message', async ({ harness }) => {
  const { messages, listener } = collect();

  await harness.subscribe({ session_id: 'missing' }, listener);

  expect(messages).toMatchObject([
    { type: 'turns.failed', session_id: 'missing', agent_id: 'main', code: ErrorCode.SESSION_NOT_FOUND },
  ]);
});

test('a session written by one harness opens in the next one on the same home', async ({ options, model }) => {
  const first = await createHarness(options);
  const session = await createSession(first.context, { workspace_root: options.cwd });
  const { messages, listener } = collect();
  await first.subscribe({ session_id: session.id }, listener);
  model.script(say('Hello'));
  await submitPrompt(first.context, { session_id: session.id, prompt_id: 'prompt-1' }, hi);
  await expect.poll(() => ended(messages)).toBe(true);
  await first.close();
  await first.close();

  const second = await createHarness(options);
  try {
    const reopened = collect();
    await second.subscribe({ session_id: session.id }, reopened.listener);
    expect((await getSession(second.context, { session_id: session.id })).id).toBe(session.id);
    const page = reopened.messages[0];
    expect(page?.type === 'turns' ? page.turns.map(replyOf) : undefined).toEqual(['Hello']);
  } finally {
    await second.close();
  }
});

test('the start-up hook runs on the assembled engine, and its failure stops the start', async ({ options }) => {
  const seen: string[] = [];
  const harness = await createHarness({
    ...options,
    beforeReady: (core) => {
      seen.push(typeof core.accessor.get);
    },
  });
  await harness.close();
  expect(seen).toEqual(['function']);

  const failure = new Error('host wiring failed');
  await expect(
    createHarness({
      ...options,
      beforeReady: () => {
        throw failure;
      },
    }),
  ).rejects.toBe(failure);
});
