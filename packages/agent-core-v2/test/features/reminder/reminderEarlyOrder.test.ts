import { createUserMessage, extractText, type Message } from '@moonshot-ai/core/llm/message';
import { call, say, type ModelRequest } from '@moonshot-ai/testkit/model';
import { expect, it, vi } from 'vitest';

import type { ContextMessage } from '#/agent/contextMemory/types';
import { historyEntryFromContext } from '#/agent/loop/history';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { AGENT_RUN_PROMPT_ORIGIN } from '#/features/subagent/session/runAgentTurn';
import { IHostClock } from '#/os/interface/hostClock';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { IWireService } from '#/wire/wire';
import { waitForPrompt } from '../../agent/loop/stubs';
import { appService, testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const date = { kind: 'date', localDate: '2026-07-29', timeZone: 'UTC', renderGeneration: 0 };
const test = it.extend<TestkitAgentFixtures>(testkitAgentFixtures(appService(IHostClock, {
  _serviceBrand: undefined,
  now: () => new Date(date.localDate),
  timeZone: () => date.timeZone,
})));
const task = 'Inspect the parser';
const ordered = ['test date', 'test state', 'test provider'].map(wrapSystemReminder);

function registerReminders(reminder: IAgentReminderService) {
  const turns: boolean[] = [];
  reminder.register('test_provider', ({ isNewTurn }) => {
    turns.push(isNewTurn);
    return isNewTurn ? 'test provider' : undefined;
  });
  reminder.register('date_change', ({ isNewTurn }) => isNewTurn ? { content: 'test date', disclosure: date } : undefined);
  reminder.registerState('workdir_moved', {
    initial: () => false,
    reduce: (seen, message) => seen || extractText(message) === wrapSystemReminder('test state'),
  }, (seen) => seen ? undefined : { content: 'test state', disclosure: 'moved' });
  return turns;
}

function userTexts(messages: readonly Message[]) {
  return messages.filter((message) => message.role === 'user').map((message) => extractText(message));
}

function modelUserTexts(request: ModelRequest) {
  return request.texts('user');
}

async function submit(loop: IAgentLoopService, text: string) {
  const { id } = loop.submit(createUserMessage(text, { origin: AGENT_RUN_PROMPT_ORIGIN }));
  expect((await waitForPrompt(loop, id, 'settled')).state).toBe('completed');
  return id;
}

test('persists the first subagent reminders before the task in model order across steps', async ({ agent, model }) => {
  const lifecycle = agent.get(IAgentLifecycleService);
  const child = await lifecycle.create({ agentId: 'child', binding: { profile: 'coder', model: 'mock-model' } });
  const scope = lifecycle.handleOf(child.agentId)!.accessor;
  const loop = scope.get(IAgentLoopService);
  await loop.ready();
  scope.get(IAgentPermissionModeService).setMode('yolo');
  const turns = registerReminders(scope.get(IAgentReminderService));
  const starts: unknown[] = [];
  const reminded: string[] = [];
  loop.loop.subscribe((event) => {
    if (event.type === 'turn.started') starts.push(event);
    if (event.type === 'prompt.reminded') reminded.push(extractText(event.message));
  });
  model.lane('subagent').script(call('TaskOutput', { timeout: 1 }, { id: 'wait' }), say('finished'));
  const id = await submit(loop, task);
  const content = [{ type: 'text', text: task }];
  expect(starts).toMatchObject([{
    turnId: 0, promptId: id, promptIds: [id], origin: AGENT_RUN_PROMPT_ORIGIN, message: { content },
  }]);
  expect(loop.promptSnapshot(id)).toMatchObject({
    id, turnId: 0, state: 'completed', message: { origin: AGENT_RUN_PROMPT_ORIGIN, content },
  });
  expect(turns).toEqual([true, false]);
  const history = userTexts(loop.rawHistory());
  expect(history.at(-1)).toBe(task);
  expect(history.filter((text) => text === task || ordered.includes(text))).toEqual([...ordered, task]);
  expect(model.requests().map(modelUserTexts)).toEqual([history, history]);
  expect(reminded.filter((text) => ordered.includes(text))).toEqual([]);
  const wire = scope.get(IWireService);
  await wire.drainPersisted();
  const records = wire.readLoopChain().map(({ record }) => record);
  expect(records.find((record) => record.type === 'turn.prompt')).toMatchObject({
    promptId: id, origin: AGENT_RUN_PROMPT_ORIGIN, input: content,
  });
  const persisted = records.flatMap((record) =>
    record.type === 'context.append_message' ? [record['message'] as ContextMessage] : [],
  );
  expect(userTexts(persisted)).toEqual(history);
  expect(persisted.filter((message) => ordered.includes(extractText(message))).map((message) => message.origin))
    .toMatchObject([
      { kind: 'injection', variant: 'date_change', ownerPromptId: id },
      { kind: 'injection', variant: 'workdir_moved', ownerPromptId: id, disclosure: 'moved' },
      { kind: 'injection', variant: 'test_provider', ownerPromptId: id },
    ]);

  model.lane('subagent').script(say('followed up'));
  await submit(loop, 'follow up');
  expect(turns).toEqual([true, false, true]);
  expect(reminded.filter((text) => ordered.includes(text))).toEqual([ordered[0], ordered[2]]);
  expect(modelUserTexts(model.requests()[2]!).filter((text) => text === 'follow up' || ordered.includes(text)))
    .toEqual([...ordered, 'follow up', ordered[0], ordered[2]]);
});

test('queues one sorted batch after the main agent prompt even with subagent origin', async ({ agent, model }) => {
  const loop = agent.get(IAgentLoopService);
  await agent.restorePersisted();
  const turns = registerReminders(agent.get(IAgentReminderService));
  const remind = vi.spyOn(loop, 'remind');
  model.script(say('finished'));
  await submit(loop, task);
  expect(turns).toEqual([true]);
  const history = userTexts(loop.rawHistory());
  expect(history.filter((text) => text === task || ordered.includes(text))).toEqual([task, ordered[1]!, ordered[0]!, ordered[2]!]);
  expect(modelUserTexts(model.requests()[0]!)).toEqual(history);
  expect(remind.mock.calls.map((batch) => userTexts(batch).filter((text) => ordered.includes(text))))
    .toEqual([[ordered[0]!, ordered[2]!]]);
});

test('queues provider reminders before state append fails when event.append is missing', async ({ agent }) => {
  interface StepStartingHooksView {
    readonly hook: {
      'step.starting'(
        event: { turnId: number; step: number; messages: readonly Message[]; profile: object },
        signal: AbortSignal,
      ): unknown;
    };
  }

  const loop = agent.get(IAgentLoopService);
  await agent.restorePersisted();
  const reminder = agent.get(IAgentReminderService);
  reminder.register('test_provider', () => 'test provider');
  reminder.registerState('test_state', {
    initial: () => null,
    reduce: (state) => state,
  }, () => ({ content: 'test state' }));

  const registry = Reflect.get(loop, 'loopHooks') as StepStartingHooksView;
  const decision = await registry.hook['step.starting'](
    { turnId: 20, step: 2, messages: loop.rawHistory(), profile: {} },
    new AbortController().signal,
  );
  loop.flushReminders();
  expect(decision).toMatchObject({
    blocked: { by: 'context-injector', reason: 'hook_failed', message: expect.stringContaining('append') },
  });
  const providers = loop.history().filter((message) =>
    message.origin?.kind === 'injection' && message.origin.variant === 'test_provider',
  );
  expect(providers.map((message) => extractText(message))).toEqual([wrapSystemReminder('test provider')]);
});

test('undo removes a user prompt and the injection prepended for that prompt', async ({ agent, model }) => {
  const loop = agent.get(IAgentLoopService);
  await agent.restorePersisted();
  const reminder = wrapSystemReminder('owned reminder');
  const hook = loop.addLoopHook({
    point: 'turn.starting',
    hook: ({ pending, prepend }) => {
      const ownerPromptId = pending.find((item) => item.kind === 'normal')?.message.attributes?.promptId;
      prepend?.(historyEntryFromContext({
        role: 'user',
        content: [{ type: 'text', text: reminder }],
        origin: { kind: 'injection', variant: 'owned', ownerPromptId },
      }));
    },
  });
  model.script(say('finished'));
  const { id } = loop.submit(createUserMessage(task, { origin: { kind: 'user' } }));
  await waitForPrompt(loop, id, 'settled');
  hook.dispose();
  expect(userTexts(loop.rawHistory()).slice(0, 2)).toEqual([reminder, task]);
  await agent.get(IAgentConversationUndoService).undo(1);
  expect(userTexts(loop.rawHistory()).filter((text) => text === reminder || text === task)).toEqual([]);
});
