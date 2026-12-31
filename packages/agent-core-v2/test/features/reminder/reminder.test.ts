import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendContext, coreMessageFromContext } from '../../agent/contextMemory/stubs';

import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { isCompactionSummaryMessage } from '#/agent/contextMemory/compactionHandoff';
import { CompactionCompleted } from '#/features/compaction/compactionOps';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { IEventBus } from '#/app/event/eventBus';
import { IFeatureManager } from '#/app/feature/featureManager';
import { createUserMessage, type Message, type UserMessage } from '@moonshot-ai/core/llm/message';
import { createTestAgent, openTestAgent, type TestAgentContext } from '../../harness';
import {
  runWillBeginStepHooks,
  type StubLoop,
} from '../../agent/loop/stubs';

function userMessage(text: string): UserMessage {
  return createUserMessage(text, { origin: { kind: 'user' } });
}

function compactionSummary(text: string): UserMessage {
  return createUserMessage(text, { origin: { kind: 'compaction_summary' } });
}

function lastText(context: IAgentLoopService): string | undefined {
  const message = context.messages().at(-1);
  const part = message?.content[0];
  return part?.type === 'text' ? part.text : undefined;
}

describe('AgentReminderService', () => {
  let ctx: TestAgentContext;
  let reminder: IAgentReminderService;
  let context: IAgentLoopService;
  let loop: StubLoop;
  let cwd: string;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'reminder-unit-'));
    ctx = createTestAgent({ enableSpContextReminders: true, cwd });
    await ctx.open();
    context = ctx.get(IAgentLoopService);
    loop = ctx.get(IAgentLoopService) as StubLoop;
    await ctx.restorePersisted();
    reminder = ctx.get(IAgentReminderService);
  });

  afterEach(async () => {
    await ctx.dispose();
    await rm(cwd, { recursive: true, force: true });
  });

  async function runInjectionStep(firstStepOfTurn = false): Promise<void> {
    await runWillBeginStepHooks(loop, firstStepOfTurn);
  }

  function spliceContext(
    start: number,
    deleteCount: number,
    inserted: readonly ContextMessage[],
  ): void {
    const loop = ctx.get(IAgentLoopService);
    const backing: Message[] = [...loop.messages()];
    const spliced = inserted.map(coreMessageFromContext);
    backing.splice(start, deleteCount, ...spliced);
    const compacted = spliced.some(isCompactionSummaryMessage);
    loop.replaceHistory(backing, compacted ? 'compaction' : 'fork');
    if (compacted) {
      ctx.get(IEventBus).publish(
        new CompactionCompleted({
          agentId: 'main',
          result: {
            summary: '',
            compactedCount: deleteCount,
            tokensBefore: 0,
            tokensAfter: 0,
          },
        }),
        ctx.agentContext,
      );
    }
  }

  it('registers providers and appends injection messages with the provider variant', async () => {
    const seen: Array<number | null> = [];

    reminder.register('recording_test', ({ lastInjectedAt }) => {
      seen.push(lastInjectedAt);
      return 'recorded reminder';
    });

    await runInjectionStep();

    expect(seen).toEqual([null]);
    expect(lastText(context)).toContain('<system-reminder>');
    expect(lastText(context)).toContain('recorded reminder');
    expect(context.messages().at(-1)?.attributes?.origin).toEqual({
      kind: 'injection',
      variant: 'recording_test',
    });
  });

  it('persists provider disclosure metadata on the injected message origin', async () => {
    reminder.register('date_test', () => ({
      content: 'date reminder',
      disclosure: {
        kind: 'date',
        renderGeneration: 4,
        localDate: '2026-07-29',
        timeZone: 'Asia/Shanghai',
      },
    }));

    await runInjectionStep();

    expect(context.messages().at(-1)?.attributes?.origin).toEqual({
      kind: 'injection',
      variant: 'date_test',
      disclosure: {
        kind: 'date',
        renderGeneration: 4,
        localDate: '2026-07-29',
        timeZone: 'Asia/Shanghai',
      },
    });
  });

  it('appends provider content parts verbatim without system-reminder wrapping', async () => {
    reminder.register('media_test', () => [
      { type: 'text', text: 'caption', meta: { kind: 'tool_lifecycle', added: ['a'], removed: ['b'] } },
      { type: 'image_url', imageUrl: { url: 'https://example.com/a.png' } },
    ]);

    await runInjectionStep();

    const message = context.messages().at(-1);
    expect(message?.content).toEqual([
      { type: 'text', text: 'caption', meta: { kind: 'tool_lifecycle', added: ['a'], removed: ['b'] } },
      { type: 'image_url', imageUrl: { url: 'https://example.com/a.png' } },
    ]);
    expect(message?.attributes?.origin).toEqual({ kind: 'injection', variant: 'media_test' });
  });

  it('skips injection when the provider returns an empty content array', async () => {
    reminder.register('empty_test', () => []);

    await runInjectionStep();

    expect(context.messages()).toHaveLength(0);
  });

  it('defers registered providers to the next step', async () => {
    let calls = 0;
    reminder.register('target', () => {
      calls++;
      return 'target reminder';
    });

    expect(calls).toBe(0);
    expect(context.messages()).toHaveLength(0);

    await runInjectionStep();

    expect(calls).toBe(1);
    expect(context.messages()).toHaveLength(1);
    expect(context.messages()[0]?.attributes?.origin).toEqual({ kind: 'injection', variant: 'target' });
  });

  it('passes the previous injection index back to the provider', async () => {
    const seen: Array<number | null> = [];

    reminder.register('recording_test', ({ lastInjectedAt }) => {
      seen.push(lastInjectedAt);
      return lastInjectedAt === null ? 'recorded reminder' : undefined;
    });

    await runInjectionStep();
    await runInjectionStep();

    expect(seen).toEqual([null, 0]);
    expect(context.messages()).toHaveLength(1);
  });

  it('exposes all live injection positions alongside the newest one', async () => {
    const seen: Array<readonly number[]> = [];

    reminder.register('recording_test', ({ injectedPositions, lastInjectedAt }) => {
      seen.push(injectedPositions);
      expect(lastInjectedAt).toBe(injectedPositions.at(-1) ?? null);
      return seen.length <= 2 ? 'recorded reminder' : undefined;
    });

    await runInjectionStep();
    spliceContext(1, 0, [userMessage('between reminders')]);
    await runInjectionStep();
    await runInjectionStep();

    expect(seen).toEqual([[], [0], [0, 2]]);
  });

  it('falls back to the previous surviving copy when the newest injection is deleted', async () => {
    const seen: Array<number | null> = [];

    reminder.register('recording_test', ({ lastInjectedAt }) => {
      seen.push(lastInjectedAt);
      return seen.length <= 2 ? 'recorded reminder' : undefined;
    });

    await runInjectionStep();
    spliceContext(1, 0, [userMessage('between reminders')]);
    await runInjectionStep();
    spliceContext(2, 1, []);
    await runInjectionStep();

    expect(seen).toEqual([null, 0, 0]);
    expect(context.messages().map((message) => message.attributes?.origin?.kind)).toEqual([
      'injection',
      'user',
    ]);
  });

  it('resets every stored injection index after context clear', async () => {
    const seenA: Array<number | null> = [];
    const seenB: Array<number | null> = [];

    reminder.register('recording_a', ({ lastInjectedAt }) => {
      seenA.push(lastInjectedAt);
      return lastInjectedAt === null ? 'recorded reminder A' : undefined;
    });
    reminder.register('recording_b', ({ lastInjectedAt }) => {
      seenB.push(lastInjectedAt);
      return lastInjectedAt === null ? 'recorded reminder B' : undefined;
    });

    await runInjectionStep();
    spliceContext(0, context.messages().length, []);
    await runInjectionStep();

    expect(seenA).toEqual([null, null]);
    expect(seenB).toEqual([null, null]);
    expect(context.messages().map((message) => message.attributes?.origin as PromptOrigin | undefined)).toEqual([
      { kind: 'injection', variant: 'recording_a' },
      { kind: 'injection', variant: 'recording_b' },
    ]);
  });

  it('re-injects at the next step after compaction swallows the reminder', async () => {
    const seen: Array<number | null> = [];

    appendContext(context,userMessage('before reminder'));
    reminder.register('recording_test', ({ lastInjectedAt }) => {
      seen.push(lastInjectedAt);
      return lastInjectedAt === null ? 'recorded reminder' : undefined;
    });

    await runInjectionStep();
    spliceContext(
      0,
      2,
      [compactionSummary('Compacted summary.')],
    );
    await runInjectionStep();

    expect(seen).toEqual([null, null]);
    expect(context.messages().map((message) => message.attributes?.origin as PromptOrigin | undefined)).toEqual([
      { kind: 'compaction_summary' },
      { kind: 'injection', variant: 'recording_test' },
    ]);
  });

  it('keeps every injection index aligned after compaction preserves injected messages', async () => {
    const seenA: Array<number | null> = [];
    const seenB: Array<number | null> = [];

    appendContext(context,
      userMessage('old request'),
      userMessage('old follow-up'),
    );
    reminder.register('recording_a', ({ lastInjectedAt }) => {
      seenA.push(lastInjectedAt);
      return lastInjectedAt === null ? 'recorded reminder A' : undefined;
    });
    reminder.register('recording_b', ({ lastInjectedAt }) => {
      seenB.push(lastInjectedAt);
      return lastInjectedAt === null ? 'recorded reminder B' : undefined;
    });

    await runInjectionStep();
    spliceContext(0, 2, [compactionSummary('Compacted summary.')]);
    await runInjectionStep();

    expect(seenA).toEqual([null, 1]);
    expect(seenB).toEqual([null, 2]);
    expect(context.messages().map((message) => message.attributes?.origin as PromptOrigin | undefined)).toEqual([
      { kind: 'compaction_summary' },
      { kind: 'injection', variant: 'recording_a' },
      { kind: 'injection', variant: 'recording_b' },
    ]);
  });

  it('re-arms per-turn providers at the first step after a compaction splice', async () => {
    const seen: boolean[] = [];
    reminder.register('per_turn_test', ({ isNewTurn }) => {
      seen.push(isNewTurn);
      return isNewTurn ? 'per-turn reminder' : undefined;
    });

    await runInjectionStep(true);
    await runInjectionStep();
    spliceContext(0, 1, [compactionSummary('Compacted summary.')]);
    await runInjectionStep();

    expect(seen).toEqual([true, false, true]);
    expect(context.messages().map((message) => message.attributes?.origin as PromptOrigin | undefined)).toEqual([
      { kind: 'compaction_summary' },
      { kind: 'injection', variant: 'per_turn_test' },
    ]);
  });

  it('re-injects only the variant dropped by compaction while keeping the surviving variant single-copy', async () => {
    const seenKept: Array<number | null> = [];
    const seenDropped: Array<number | null> = [];
    reminder.register('kept_variant', ({ lastInjectedAt }) => {
      seenKept.push(lastInjectedAt);
      return lastInjectedAt === null ? 'kept reminder' : undefined;
    });
    reminder.register('dropped_variant', ({ lastInjectedAt }) => {
      seenDropped.push(lastInjectedAt);
      return lastInjectedAt === null ? 'dropped reminder' : undefined;
    });

    const hasVariant = (message: ContextMessage, variant: string): boolean => {
      const origin = message.attributes?.origin;
      return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === variant;
    };

    await runInjectionStep();
    const keptMessage = context.messages().find((message) => hasVariant(message, 'kept_variant'));
    expect(keptMessage).toBeDefined();
    spliceContext(0, context.messages().length, [
      compactionSummary('Compacted summary.'),
      keptMessage!,
    ]);
    await runInjectionStep();

    expect(seenKept).toEqual([null, 1]);
    expect(seenDropped).toEqual([null, null]);
    expect(context.messages().map((message) => message.attributes?.origin as PromptOrigin | undefined)).toEqual([
      { kind: 'compaction_summary' },
      { kind: 'injection', variant: 'kept_variant' },
      { kind: 'injection', variant: 'dropped_variant' },
    ]);
    expect(context.messages().filter((message) => hasVariant(message, 'kept_variant'))).toHaveLength(1);
    expect(context.messages().filter((message) => hasVariant(message, 'dropped_variant'))).toHaveLength(1);
  });

  it('does not re-arm the new-turn flag for non-compaction splices', async () => {
    const seen: boolean[] = [];
    reminder.register('per_turn_test', ({ isNewTurn }) => {
      seen.push(isNewTurn);
      return undefined;
    });

    await runInjectionStep(true);
    spliceContext(0, 0, [userMessage('between steps')]);
    await runInjectionStep();

    expect(seen).toEqual([true, false]);
  });

  it('keeps same-step reminders queued before a compaction splice without re-running the injector', async () => {
    const seen: boolean[] = [];
    reminder.register('per_turn_test', ({ isNewTurn }) => {
      seen.push(isNewTurn);
      return isNewTurn ? 'per-turn reminder' : undefined;
    });
    loop.addLoopHook({
      id: 'test-compaction',
      point: 'step.starting',
      hook: () => {
        spliceContext(0, 1, [compactionSummary('Compacted summary.')]);
      },
    });

    await runInjectionStep(true);

    expect(seen).toEqual([true]);
    expect(context.messages().map((message) => message.attributes?.origin as PromptOrigin | undefined)).toEqual([
      { kind: 'compaction_summary' },
      { kind: 'injection', variant: 'per_turn_test' },
    ]);
  });

  it('appends tagged raw messages verbatim with the injection origin stamped', async () => {
    reminder.register('schema_test', () => ({
      message: {
        role: 'system',
        content: [],
        tools: [{ name: 'TestTool', description: 'test tool', parameters: { type: 'object' } }],
      },
    }));

    await runInjectionStep();

    const message = context.messages().at(-1);
    expect(message?.role).toBe('system');
    if (message?.role !== 'system') throw new Error('expected system message');
    expect(message.tools).toEqual([
      { name: 'TestTool', description: 'test tool', parameters: { type: 'object' } },
    ]);
    expect(message?.attributes?.origin).toEqual({ kind: 'injection', variant: 'schema_test' });
  });

  it('stamps the disclosure on tagged raw messages returned through the result wrapper', async () => {
    reminder.register('schema_test', () => ({
      content: { message: { role: 'user', content: [{ type: 'text', text: 'raw' }] } },
      disclosure: { kind: 'test_receipt', id: 'r1' },
    }));

    await runInjectionStep();

    expect(context.messages().at(-1)?.attributes?.origin).toEqual({
      kind: 'injection',
      variant: 'schema_test',
      disclosure: { kind: 'test_receipt', id: 'r1' },
    });
  });

  it('skips tagged raw messages with neither content nor tools', async () => {
    reminder.register('empty_raw_test', () => ({ message: { role: 'system', content: [] } }));

    await runInjectionStep();

    expect(context.messages()).toHaveLength(0);
  });

  it('skips a throwing step provider and still runs the rest', async () => {
    reminder.register('step_throwing', () => {
      throw new Error('boom');
    });
    reminder.register('step_surviving', () => 'surviving reminder');

    await runInjectionStep();

    expect(context.messages()).toHaveLength(1);
    expect(lastText(context)).toContain('surviving reminder');
  });

  it('skips a rejecting step provider and still runs the rest', async () => {
    reminder.register('step_rejecting', () => Promise.reject(new Error('boom')));
    reminder.register('step_surviving', () => 'surviving reminder');

    await runInjectionStep();

    expect(context.messages()).toHaveLength(1);
    expect(lastText(context)).toContain('surviving reminder');
  });

  it('installs effects only after restore and only once', async () => {
    const local = await openTestAgent({ enableSpContextReminders: true, cwd });
    const localLoop = local.get(IAgentLoopService) as StubLoop;
    const localReminder = local.get(IAgentReminderService);
    let calls = 0;
    localReminder.register('restore_test', () => {
      calls += 1;
      return undefined;
    });

    await runWillBeginStepHooks(localLoop, false);
    expect(calls).toBe(0);

    await local.restorePersisted();
    await runWillBeginStepHooks(localLoop, false);
    expect(calls).toBe(1);

    await local.dispose();
    await runWillBeginStepHooks(localLoop, false);
    expect(calls).toBe(1);
  });

  it('emits state reminders through the step channel once and re-emits after compaction drops them', async () => {
    let version = 1;
    reminder.registerState<number>(
      'state_test',
      {
        initial: () => 0,
        reduce: (state, message) => {
          const origin = message.attributes?.origin as PromptOrigin | undefined;
          if (origin?.kind === 'compaction_summary') return 0;
          if (origin?.kind === 'injection' && origin.variant === 'state_test') {
            return (origin.disclosure as { version: number }).version;
          }
          return state;
        },
      },
      (state) => (state >= version ? undefined : {
        content: `state v${String(version)}`,
        disclosure: { version },
      }),
    );

    await runInjectionStep();
    await runInjectionStep();
    expect(context.messages().map((message) => message.attributes?.origin)).toEqual([
      { kind: 'injection', variant: 'state_test', disclosure: { version: 1 } },
    ]);

    version = 2;
    await runInjectionStep();
    expect(context.messages()).toHaveLength(2);

    spliceContext(0, context.messages().length, [compactionSummary('Compacted summary.')]);
    await runInjectionStep();
    expect(context.messages().map((message) => message.attributes?.origin)).toEqual([
      { kind: 'compaction_summary' },
      { kind: 'injection', variant: 'state_test', disclosure: { version: 2 } },
    ]);
  });

  it('cleans the registry and hook when the feature is withdrawn', async () => {
    let calls = 0;
    reminder.register('withdraw_test', () => {
      calls += 1;
      return undefined;
    });
    await runInjectionStep();
    expect(calls).toBe(1);

    await ctx.get(IFeatureManager).unprovideUnit('reminder');
    await runInjectionStep();

    expect(calls).toBe(1);
    expect(() => ctx.get(IAgentReminderService)).toThrow("unknown service 'agentReminderService'");
  });

});
