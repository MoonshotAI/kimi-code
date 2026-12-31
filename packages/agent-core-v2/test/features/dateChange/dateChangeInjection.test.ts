import { mkdtemp, rm } from 'node:fs/promises';
import { appendContext } from '../../agent/contextMemory/stubs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { say } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/features/agentProfile/catalog/agentProfileCatalog';
import {
  AgentDateChangeService,
  IAgentDateChangeService,
} from '#/features/dateChange/dateChangeService';
import { IHostClock } from '#/os/interface/hostClock';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import {
  InMemoryWireRecordPersistence,
  appService,
  createTestAgent,
  hostEnvironmentServices,
  openTestAgent,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';
import { runStepStarting } from '@moonshot-ai/core/hook/loop/run';
import type { LoopHookRegistry } from '@moonshot-ai/core/hook/loop/registry';
import type { Message } from '@moonshot-ai/core/llm/message';
import { compactForReminderTest } from '../../harness/stateReminders';
import { hostPathClass } from '../../mcpCore/stubs';

const TEST_TIME_ZONE = 'Asia/Shanghai';
const INITIAL_INSTANT = '2026-07-29T04:00:00.000Z';

interface TestHostClock extends IHostClock {
  set(iso: string): void;
}

function testHostClock(initialIso: string): TestHostClock {
  let current = new Date(initialIso);
  return {
    _serviceBrand: undefined,
    now: () => new Date(current),
    timeZone: () => TEST_TIME_ZONE,
    set: (iso) => {
      current = new Date(iso);
    },
  };
}

function systemPromptWithDate(iso: string): string {
  return [
    'You are a deterministic test agent.',
    '',
    `The current date and time in ISO format is \`${iso}\`. This was captured when the session started and does not update.`,
  ].join('\n');
}

function updateSystemPrompt(profile: IAgentLoopService, systemPrompt: string, cwd: string): void {
  profile.update({
    systemPrompt,
    environmentDisclosure: { cwd },
  });
}

function dateReminders(context: IAgentLoopService): readonly ContextMessage[] {
  return context.messages().filter((message) => {
    const origin = message.attributes?.origin;
    return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === 'date_change';
  });
}

function messageText(message: ContextMessage): string {
  return message.content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('');
}

async function stepBoundary(loop: IAgentLoopService): Promise<void> {
  const registry = Reflect.get(loop, 'loopHooks') as LoopHookRegistry;
  const appended: Message[] = [];
  await runStepStarting(
    registry.hook,
    {
      turnId: 0,
      step: 1,
      messages: loop.rawHistory(),
      profile: { systemPrompt: loop.getSystemPrompt() },
      append: (message) => {
        appended.push(message);
      },
    },
    new AbortController().signal,
  );
  if (appended.length > 0) {
    loop.remind(...appended);
    loop.flushReminders();
  }
  loop.flushReminders();
}

describe('AgentDateChangeService', () => {
  let ctx: TestAgentContext;
  let context: IAgentLoopService;
  let clock: TestHostClock;
  let loop: IAgentLoopService;
  let profile: IAgentLoopService;
  const model = useTestkitModel();

  beforeEach(async () => {
    clock = testHostClock(INITIAL_INSTANT);
    ctx = createTestAgent({ autoConfigure: false, model: model() }, appService(IHostClock, clock));
    await ctx.open();
    context = ctx.get(IAgentLoopService);
    loop = ctx.get(IAgentLoopService);
    profile = ctx.get(IAgentLoopService);
    await ctx.restorePersisted();
    ctx.configure();
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('injects on the first step even when the system prompt text states today\'s date', async () => {
    updateSystemPrompt(profile, systemPromptWithDate(INITIAL_INSTANT), ctx.get(ISessionContext).cwd);

    await stepBoundary(loop);

    const reminders = dateReminders(context);
    expect(reminders).toHaveLength(1);
    expect(messageText(reminders[0] as ContextMessage)).toContain('2026-07-29');
  });

  it('discloses the current date and stays quiet when the system prompt text is stale', async () => {
    updateSystemPrompt(
      profile,
      systemPromptWithDate('2026-07-28T04:00:00.000Z'),
      ctx.get(ISessionContext).cwd,
    );

    await stepBoundary(loop);

    const reminders = dateReminders(context);
    expect(reminders).toHaveLength(1);
    const first = reminders[0];
    expect(first).toBeDefined();
    const text = messageText(first as ContextMessage);
    expect(text).toContain("Today's date is 2026-07-29");
    expect(first?.attributes?.origin).toMatchObject({
      kind: 'injection',
      variant: 'date_change',
      disclosure: {
        kind: 'date',
        renderGeneration: 0,
        localDate: '2026-07-29',
        timeZone: TEST_TIME_ZONE,
      },
    });

    await stepBoundary(loop);
    expect(dateReminders(context)).toHaveLength(1);
  });

  it('announces each date crossed by a long-lived session', async () => {
    updateSystemPrompt(profile, systemPromptWithDate(INITIAL_INSTANT), ctx.get(ISessionContext).cwd);
    await stepBoundary(loop);

    clock.set('2026-07-30T04:00:00.000Z');
    await stepBoundary(loop);

    let reminders = dateReminders(context);
    expect(reminders).toHaveLength(2);
    expect(messageText(reminders[1] as ContextMessage)).toContain('2026-07-30');

    clock.set('2026-07-31T04:00:00.000Z');
    await stepBoundary(loop);

    reminders = dateReminders(context);
    expect(reminders).toHaveLength(3);
    expect(messageText(reminders[2] as ContextMessage)).toContain('2026-07-31');
    expect(reminders[2]?.attributes?.origin).toMatchObject({
      disclosure: {
        kind: 'date',
        renderGeneration: 0,
        localDate: '2026-07-31',
      },
    });
  });

  it('injects on the first step when a persisted prompt crosses midnight before resume', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    await ctx.dispose();
    ctx = await openTestAgent({ persistence }, appService(IHostClock, clock));
    profile = ctx.get(IAgentLoopService);
    updateSystemPrompt(profile, systemPromptWithDate(INITIAL_INSTANT), ctx.get(ISessionContext).cwd);
    await ctx.wire.flush();
    await ctx.dispose();

    clock.set('2026-07-30T04:00:00.000Z');
    ctx = createTestAgent(
      { autoConfigure: false, persistence },
      appService(IHostClock, clock),
    );
    await ctx.restorePersisted();
    context = ctx.get(IAgentLoopService);
    loop = ctx.get(IAgentLoopService);

    await stepBoundary(loop);

    const reminders = dateReminders(context);
    expect(reminders).toHaveLength(1);
    expect(messageText(reminders[0] as ContextMessage)).toContain('2026-07-30');
  });

  it('discloses the current date after resuming a legacy profile without disclosure metadata', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    await ctx.dispose();
    ctx = await openTestAgent({ persistence }, appService(IHostClock, clock));
    profile = ctx.get(IAgentLoopService);
    await profile.applyBindingSnapshot({
      modelAlias: 'mock-model',
      profileName: 'agent',
      thinkingLevel: 'off',
      systemPrompt: systemPromptWithDate(INITIAL_INSTANT),
      disallowedTools: [],
    });
    await ctx.wire.flush();
    const legacyBind = persistence.records.findLast((record) => record.type === 'profile.bind');
    expect(legacyBind?.['environmentDisclosure']).toBeUndefined();
    await ctx.dispose();

    clock.set('2026-07-30T04:00:00.000Z');
    ctx = createTestAgent(
      { autoConfigure: false, persistence },
      appService(IHostClock, clock),
    );
    await ctx.restorePersisted();
    context = ctx.get(IAgentLoopService);
    loop = ctx.get(IAgentLoopService);

    await stepBoundary(loop);
    const initial = dateReminders(context);
    expect(initial).toHaveLength(1);
    expect(messageText(initial[0] as ContextMessage)).toContain('2026-07-30');

    clock.set('2026-07-31T04:00:00.000Z');
    await stepBoundary(loop);
    const reminders = dateReminders(context);
    expect(reminders).toHaveLength(2);
    expect(messageText(reminders[1] as ContextMessage)).toContain('2026-07-31');
  });

  it('announces a crossed midnight through a real bind rendered from the host clock', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-date-bind-home-'));
    try {
      await ctx.dispose();
      ctx = await openTestAgent(appService(IHostClock, clock), hostEnvironmentServices(homeDir, hostPathClass));
      context = ctx.get(IAgentLoopService);
      loop = ctx.get(IAgentLoopService);
      profile = ctx.get(IAgentLoopService);
        await ctx.restorePersisted();

      await profile.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });

      await stepBoundary(loop);
      const initial = dateReminders(context);
      expect(initial).toHaveLength(1);
      expect(messageText(initial[0] as ContextMessage)).toContain('2026-07-29');

      clock.set('2026-07-30T04:00:00.000Z');
      await stepBoundary(loop);

      const reminders = dateReminders(context);
      expect(reminders).toHaveLength(2);
      expect(messageText(reminders[1] as ContextMessage)).toContain('2026-07-30');
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('folds the latest visible date reminder regardless of legacy renderGeneration metadata', async () => {
    updateSystemPrompt(
      profile,
      'You are a deterministic test agent.',
      ctx.get(ISessionContext).cwd,
    );

    await stepBoundary(loop);
    expect(dateReminders(context)).toHaveLength(1);

    appendContext(context, {
      role: 'user',
      content: [{ type: 'text', text: 'high generation older reminder' }],
      origin: {
        kind: 'injection',
        variant: 'date_change',
        disclosure: {
          kind: 'date',
          renderGeneration: 100,
          localDate: '2026-07-28',
          timeZone: TEST_TIME_ZONE,
        },
      },
    });
    appendContext(context, {
      role: 'user',
      content: [{ type: 'text', text: 'low generation newer reminder' }],
      origin: {
        kind: 'injection',
        variant: 'date_change',
        disclosure: {
          kind: 'date',
          renderGeneration: 1,
          localDate: '2026-07-29',
          timeZone: TEST_TIME_ZONE,
        },
      },
    });

    await stepBoundary(loop);

    expect(dateReminders(context)).toHaveLength(3);
  });

  it('keeps the structured reminder metadata exactly once across undo and the next step', async () => {
    updateSystemPrompt(
      profile,
      'You are a deterministic test agent.',
      ctx.get(ISessionContext).cwd,
    );
    model().script(say('first answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first turn' }] });
    await ctx.untilTurnEnd();
    await stepBoundary(loop);
    expect(dateReminders(context)).toHaveLength(1);

    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx.get(IAgentConversationUndoService).undo(1);
    expect(dateReminders(context).length).toBeLessThanOrEqual(1);
    model().script(say('replacement answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'replacement turn' }] });
    await ctx.untilTurnEnd();

    await stepBoundary(loop);

    expect(dateReminders(context)).toHaveLength(1);
  });

  it('keeps the initial date disclosure across undo and the next step', async () => {
    updateSystemPrompt(
      profile,
      'You are a deterministic test agent.',
      ctx.get(ISessionContext).cwd,
    );
    model().script(say('first answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first turn' }] });
    await ctx.untilTurnEnd();
    await stepBoundary(loop);
    expect(dateReminders(context)).toHaveLength(1);

    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx.get(IAgentConversationUndoService).undo(1);
    expect(dateReminders(context).length).toBeLessThanOrEqual(1);
    model().script(say('replacement answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'replacement turn' }] });
    await ctx.untilTurnEnd();

    await stepBoundary(loop);

    const reminders = dateReminders(context);
    expect(reminders).toHaveLength(1);
    expect(messageText(reminders[0] as ContextMessage)).toContain('2026-07-29');
  });

  it('re-injects the current date after compaction drops the earlier reminder', async () => {
    updateSystemPrompt(
      profile,
      'You are a deterministic test agent.',
      ctx.get(ISessionContext).cwd,
    );
    model().script(say('first answer'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first turn' }] });
    await ctx.untilTurnEnd();
    expect(dateReminders(context)).toHaveLength(1);

    await compactForReminderTest(ctx, model());
    expect(dateReminders(context)).toHaveLength(0);

    model().script(say('after compaction'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'after compaction' }] });
    await ctx.untilTurnEnd();

    const reminders = dateReminders(context);
    expect(reminders).toHaveLength(1);
    expect(messageText(reminders[0] as ContextMessage)).toContain('2026-07-29');

    model().script(say('next step'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'next turn' }] });
    await ctx.untilTurnEnd();
    expect(dateReminders(context)).toHaveLength(1);
  });

  it('discloses the current date on the first step and stays quiet', async () => {
    updateSystemPrompt(
      profile,
      'You are a deterministic test agent.',
      ctx.get(ISessionContext).cwd,
    );

    await stepBoundary(loop);

    const reminders = dateReminders(context);
    expect(reminders).toHaveLength(1);
    expect(messageText(reminders[0] as ContextMessage)).toContain('2026-07-29');
    expect(reminders[0]?.attributes?.origin).toMatchObject({
      kind: 'injection',
      variant: 'date_change',
      disclosure: {
        kind: 'date',
        renderGeneration: 0,
        localDate: '2026-07-29',
        timeZone: TEST_TIME_ZONE,
      },
    });

    await stepBoundary(loop);
    expect(dateReminders(context)).toHaveLength(1);
  });

  it('announces a crossed midnight after the initial disclosure', async () => {
    updateSystemPrompt(
      profile,
      'You are a deterministic test agent.',
      ctx.get(ISessionContext).cwd,
    );
    await stepBoundary(loop);
    expect(dateReminders(context)).toHaveLength(1);

    clock.set('2026-07-30T04:00:00.000Z');
    await stepBoundary(loop);

    const reminders = dateReminders(context);
    expect(reminders).toHaveLength(2);
    expect(messageText(reminders[1] as ContextMessage)).toContain('2026-07-30');

    await stepBoundary(loop);
    expect(dateReminders(context)).toHaveLength(2);
  });

  it('discloses then announces when the snapshot cwd is empty', async () => {
    updateSystemPrompt(profile, 'You are a deterministic test agent.', '');
    await stepBoundary(loop);
    expect(dateReminders(context)).toHaveLength(1);

    clock.set('2026-07-30T04:00:00.000Z');
    await stepBoundary(loop);

    const reminders = dateReminders(context);
    expect(reminders).toHaveLength(2);
    expect(messageText(reminders[1] as ContextMessage)).toContain('2026-07-30');
  });

  it('never injects when the snapshot belongs to a different cwd', async () => {
    updateSystemPrompt(profile, 'You are a deterministic test agent.', '/some/other/workspace');

    await stepBoundary(loop);
    expect(dateReminders(context)).toHaveLength(0);

    clock.set('2026-07-30T04:00:00.000Z');
    await stepBoundary(loop);
    expect(dateReminders(context)).toHaveLength(0);
  });

  it('keeps one provider registration across repeated restore', async () => {
    updateSystemPrompt(
      profile,
      'You are a deterministic test agent.',
      ctx.get(ISessionContext).cwd,
    );

    expect(ctx.get(IAgentDateChangeService)).toBeInstanceOf(AgentDateChangeService);
    await stepBoundary(loop);
    expect(dateReminders(context)).toHaveLength(1);

    await ctx.restorePersisted();
    await ctx.restorePersisted();
    clock.set('2026-07-30T04:00:00.000Z');
    await stepBoundary(loop);

    expect(dateReminders(context)).toHaveLength(2);
  });

  it('labels the disclosure and change reminders with the local client timezone', async () => {
    updateSystemPrompt(
      profile,
      'You are a deterministic test agent.',
      ctx.get(ISessionContext).cwd,
    );
    await stepBoundary(loop);

    const initial = dateReminders(context);
    expect(initial).toHaveLength(1);
    const initialText = messageText(initial[0] as ContextMessage);
    expect(initialText).toContain('2026-07-29');
    expect(initialText).toContain(TEST_TIME_ZONE);
    expect(initialText).toContain('local client');

    clock.set('2026-07-30T04:00:00.000Z');
    await stepBoundary(loop);

    const reminders = dateReminders(context);
    expect(reminders).toHaveLength(2);
    const changeText = messageText(reminders[1] as ContextMessage);
    expect(changeText).toContain('2026-07-30');
    expect(changeText).toContain(TEST_TIME_ZONE);
    expect(changeText).toContain('local client');
  });
});

describe('AgentDateChangeService on a Windows session cwd', () => {
  let ctx: TestAgentContext | undefined;
  let clock: TestHostClock;

  async function startAgent(sessionCwd: string, renderedCwd: string): Promise<IAgentLoopService> {
    clock = testHostClock(INITIAL_INSTANT);
    ctx = createTestAgent({ autoConfigure: false, cwd: sessionCwd }, appService(IHostClock, clock));
    await ctx.restorePersisted();
    ctx.configure();
    const loop = ctx.get(IAgentLoopService);
    updateSystemPrompt(loop, 'You are a deterministic test agent.', renderedCwd);
    return loop;
  }

  afterEach(async () => {
    try {
      await ctx?.expectResumeMatches();
    } finally {
      await ctx?.dispose();
      ctx = undefined;
    }
  });

  it.each([
    ['the SDK spells the session cwd with forward slashes', 'C:/Users/me/project'],
    ['the drive letter is lower case', 'c:\\Users\\me\\project'],
  ])('discloses and announces the date when %s', async (_, sessionCwd) => {
    const loop = await startAgent(sessionCwd, 'C:\\Users\\me\\project');

    await stepBoundary(loop);
    expect(dateReminders(loop).map(messageText)).toEqual([expect.stringContaining('2026-07-29')]);

    clock.set('2026-07-30T04:00:00.000Z');
    await stepBoundary(loop);
    expect(dateReminders(loop).map(messageText)).toEqual([
      expect.stringContaining('2026-07-29'),
      expect.stringContaining('The date has changed. Today\'s date is now 2026-07-30'),
    ]);
  });

  it('never injects when the snapshot belongs to another Windows directory', async () => {
    const loop = await startAgent('C:/Users/me/other', 'C:\\Users\\me\\project');

    await stepBoundary(loop);
    clock.set('2026-07-30T04:00:00.000Z');
    await stepBoundary(loop);

    expect(dateReminders(loop)).toHaveLength(0);
  });
});
