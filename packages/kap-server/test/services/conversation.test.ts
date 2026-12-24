import {
  CoreLoopEvent,
  IAgentBlobService,
  IAgentLoopService,
  IEventBus,
  IEventDispatcher,
  ILogService,
  HookExecuted,
  InteractionRequestEvent,
  InteractionResolvedEvent,
  makeAgentScopeContext,
  type IAgentScopeHandle,
} from '@moonshot-ai/agent-core-v2';
import type { CollectionView } from '@moonshot-ai/agent-core-v2/_base/di/collection';
import { ContextAppendLoopEvent, ContextAppendMessage, ContextClear, ContextUndo } from '@moonshot-ai/agent-core-v2/agent/contextMemory/contextEvents';
import type { LoopRecordedEvent } from '@moonshot-ai/agent-core-v2/agent/contextMemory/loopEventFold';
import { LlmToolsSnapshot } from '@moonshot-ai/agent-core-v2/agent/loop/llmRequestOps';
import { TurnEnded, TurnPrompt } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import { ConfigUpdate, ProfileBind, WarningIssued } from '@moonshot-ai/agent-core-v2/agent/profile/profileOps';
import { TaskStarted } from '@moonshot-ai/agent-core-v2/features/task/agent/taskOps';
import type { AgentTaskInfo } from '@moonshot-ai/agent-core-v2/features/task/agent/types';
import { AgentStateService } from '@moonshot-ai/agent-core-v2/agent/state/agentStateService';
import { ToolUpdated } from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutorEvents';
import { EventBusService } from '@moonshot-ai/agent-core-v2/app/event/eventBusService';
import type { ContentPart, StreamedMessagePart } from '@moonshot-ai/core/llm/message';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { EventDispatcherService } from '@moonshot-ai/agent-core-v2/state/eventDispatcherService';
import type { WireRecord } from '@moonshot-ai/agent-core-v2/wire/record';
import type { IWireService } from '@moonshot-ai/agent-core-v2/wire/wire';
import { describe, expect, it, vi } from 'vitest';

import type { ConversationItem, ConversationTurn } from '../../src/protocol/conversation';
import {
  applyConversationRecord,
  createConversationState,
  settleOrphanTurns,
  undoConversationTurns,
  type ConversationFork,
  type ConversationState,
} from '../../src/services/conversation/conversationFold';
import { ConversationFeed, type ConversationEvent, type FeedEvent } from '../../src/services/conversation/conversationFeed';
import { withModelContext } from '../../src/services/conversation/modelContext';

let clock = 1_000;

function record(type: string, payload: Record<string, unknown>): WireRecord {
  return { type, agentId: 'main', ...payload, time: clock++ };
}

const turnPrompt = (turnId: number | undefined, promptId: string | undefined, origin?: Record<string, unknown>): WireRecord =>
  record('turn.prompt', { turnId, promptId, origin: origin ?? { kind: 'user' }, input: [] });

const message = (
  role: 'user' | 'assistant' | 'tool',
  content: string,
  extra: Record<string, unknown> = {},
): WireRecord =>
  record('context.append_message', {
    message: { role, content: [{ type: 'text', text: content }], toolCalls: [], ...extra },
  });

const userMessage = (id: string | undefined, text: string, origin?: Record<string, unknown>): WireRecord =>
  message('user', text, { id, origin: origin ?? { kind: 'user' } });

const loop = (event: Record<string, unknown>): WireRecord => record('context.append_loop_event', { event });

const stepBegin = (turnId: number, step: number, uuid: string): WireRecord =>
  loop({ type: 'step.begin', uuid, turnId: String(turnId), step });

const stepEnd = (turnId: number, step: number, uuid: string, extra: Record<string, unknown> = {}): WireRecord =>
  loop({ type: 'step.end', uuid, turnId: String(turnId), step, ...extra });

const contentPart = (
  turnId: number,
  step: number,
  stepUuid: string,
  part: Record<string, unknown>,
  block?: number,
  timing: { startedAt?: number; durationMs?: number } = {},
): WireRecord => loop({ type: 'content.part', turnId: String(turnId), step, stepUuid, part, block, ...timing });

const toolCall = (turnId: number, step: number, stepUuid: string, toolCallId: string, name: string, args?: unknown): WireRecord =>
  loop({ type: 'tool.call', turnId: String(turnId), step, stepUuid, toolCallId, name, args });

const toolResult = (toolCallId: string, output: unknown, isError?: boolean): WireRecord =>
  loop({ type: 'tool.result', toolCallId, result: { output, isError, durationMs: 5 } });

const turnEnded = (turnId: number, reason: string, extra: Record<string, unknown> = {}): WireRecord =>
  record('turn.ended', { turnId, reason, ...extra });

const notificationXml = (taskId: string, extra = ''): string =>
  `<notification id="task:${taskId}:completed" category="task" type="task.completed" source_kind="background_task" source_id="${taskId}">\nTitle: Background process completed\nSeverity: info\n${taskId} completed.${extra}\n</notification>`;

function fold(records: readonly WireRecord[], fork?: ConversationFork, debug?: boolean): ConversationState {
  const state = createConversationState('main', fork, debug);
  for (const entry of records) applyConversationRecord(state, entry);
  return state;
}

function shape(turn: ConversationTurn | undefined): string[] {
  return (turn?.items ?? []).map((item) => {
    switch (item.type) {
      case 'user_message':
        return `${item.placement}:${item.text}`;
      case 'assistant_message':
      case 'reasoning':
        return `${item.type}:${item.text}`;
      case 'tool_call':
        return `tool:${item.item_id}:${item.status}`;
      case 'notification':
        return `notification:${item.notification_id}`;
      case 'system':
        return item.kind;
    }
  });
}

const iso = (ms: number): string => new Date(ms).toISOString();

describe('conversation fold', () => {
  it('folds a turn into ordered items keyed by step and block and sums the ended steps', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'hello'),
      userMessage(undefined, '<system-reminder>', { kind: 'injection' }),
      stepBegin(0, 1, 's1'),
      contentPart(0, 1, 's1', { type: 'think', think: 'plan', encrypted: 'sig' }, 0),
      contentPart(0, 1, 's1', { type: 'think', think: 'hidden', hidden: true }, 1),
      contentPart(0, 1, 's1', { type: 'text', text: 'answer' }, 2),
      toolCall(0, 1, 's1', 'call-1', 'Bash', { command: 'ls' }),
      toolResult('call-1', 'a\nb'),
      stepEnd(0, 1, 's1', {
        finishReason: 'tool_use',
        usage: { inputOther: 3, output: 2, inputCacheCreation: 1, raw: { provider: 'example' } },
        llmFirstTokenLatencyMs: 40,
        llmServerDecodeMs: 7,
      }),
      record('turn.step.retrying', {
        turnId: 0,
        step: 1,
        stepId: 's1',
        failedAttempt: 1,
        nextAttempt: 2,
        maxAttempts: 2,
        delayMs: 0,
        errorName: 'APIStatusError',
        errorMessage: 'retry',
        statusCode: 429,
      }),
    ]);

    expect(state.turns[0]?.retry).toMatchObject({ attempt: 1, next_attempt: 2, max_attempts: 2 });
    applyConversationRecord(state, record('turn.step.started', { turnId: 0, step: 1, stepId: 's1' }));
    expect(state.turns[0]?.retry).toBeUndefined();
    for (const entry of [
      stepBegin(0, 2, 's2'),
      stepEnd(0, 2, 's2', { finishReason: 'end_turn', usage: { inputOther: 5, output: 1, inputCacheRead: 4, inputCacheCreation: 0 } }),
      turnEnded(0, 'completed', { durationMs: 120 }),
    ]) {
      applyConversationRecord(state, entry);
    }

    const [turn] = state.turns;
    expect(turn?.turn_id).toMatch(/^t_[0-9a-f]{12}$/);
    expect(turn).toMatchObject({
      ordinal: 0,
      turn_number: 0,
      kind: 'agent',
      status: 'ended',
      outcome: 'completed',
      duration_ms: 120,
      usage: { input_other: 8, output: 3, input_cache_read: 4, input_cache_creation: 1 },
    });
    expect(turn?.end_reason).toBeUndefined();
    expect(turn?.steps).toEqual([
      {
        index: 1,
        outcome: 'completed',
        started_at: expect.any(String),
        ended_at: expect.any(String),
        finish_reason: 'tool_use',
        usage: { input_other: 3, output: 2, input_cache_read: 0, input_cache_creation: 1 },
      },
      expect.objectContaining({ index: 2, outcome: 'completed', finish_reason: 'end_turn' }),
    ]);
    expect(shape(turn)).toEqual(['opener:hello', 'reasoning:plan', 'assistant_message:answer', 'tool:call-1:ended']);
    expect(turn?.items[0]).toEqual({
      type: 'user_message',
      item_id: 'p1',
      status: 'ended',
      outcome: 'completed',
      created_at: expect.any(String),
      prompt_ids: ['p1'],
      placement: 'opener',
      origin: { kind: 'user' },
      text: 'hello',
      attachments: [],
      skills: [],
    });
    expect(turn?.items.map((item) => item.item_id)).toEqual(['p1', 's1:0', 's1:2', 'call-1']);
    expect(turn?.items[3]).toMatchObject({ name: 'Bash', input: { command: 'ls' }, output: 'a\nb', outcome: 'completed', step_index: 1 });
  });

  it('folds turn.ended continuation onto the turn header and omits it for legacy records', () => {
    const state = fold([
      turnPrompt(0, 'p0'), userMessage('p0', 'first'), turnEnded(0, 'completed', { continuation: 'turn' }),
      turnPrompt(1, 'p1'), userMessage('p1', 'second'), turnEnded(1, 'completed', { continuation: 'background' }),
      turnPrompt(2, 'p2'), userMessage('p2', 'third'), turnEnded(2, 'completed', { continuation: 'none' }),
      turnPrompt(3, 'p3'), userMessage('p3', 'legacy'), turnEnded(3, 'completed'),
    ]);

    expect(state.turns.map((turn) => turn.continuation)).toEqual(['turn', 'background', 'none', undefined]);
  });

  it('appends the parts of a step without rescanning the items already in its turn', () => {
    const state = fold([turnPrompt(0, 'p1'), userMessage('p1', 'hello'), stepBegin(0, 1, 's1')]);
    const turn = state.turns[0]!;
    let itemReads = 0;
    turn.items = new Proxy(turn.items, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) itemReads++;
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    const parts = 200;
    for (let block = 0; block < parts; block++) {
      applyConversationRecord(state, contentPart(0, 1, 's1', { type: 'think', think: `t${String(block)}` }, block));
    }
    applyConversationRecord(state, contentPart(0, 1, 's1', { type: 'think', think: 'rewritten' }, 0));

    expect(itemReads).toBeLessThan(parts * 2);
    expect(turn.items).toHaveLength(parts + 1);
    expect(turn.items[1]).toMatchObject({ item_id: 's1:0', text: 'rewritten' });
  });

  it('attaches the request debug to the last item of each step only when debugging', () => {
    const records = [
      turnPrompt(0, 'p1'),
      userMessage('p1', 'hello'),
      stepBegin(0, 1, 's1'),
      contentPart(0, 1, 's1', { type: 'text', text: 'answer' }, 0),
      toolCall(0, 1, 's1', 'call-1', 'Bash', { command: 'ls' }),
      stepEnd(0, 1, 's1', {
        finishReason: 'tool_use',
        usage: { inputOther: 3, output: 2, inputCacheCreation: 1 },
        llmFirstTokenLatencyMs: 40,
        llmServerDecodeMs: 7,
      }),
    ];

    expect(fold(records).turns[0]?.items.map((item) => item.debug)).toEqual([undefined, undefined, undefined]);
    expect(fold(records, undefined, true).turns[0]?.items.map((item) => item.debug)).toEqual([
      undefined,
      undefined,
      {
        finish_reason: 'tool_use',
        usage: { input_other: 3, output: 2, input_cache_read: 0, input_cache_creation: 1 },
        timing: { first_token_ms: 40, server_decode_ms: 7 },
      },
    ]);
  });

  it('carries the provider, protocol, model and request id of each step into its request debug', () => {
    const records = [
      turnPrompt(0, 'p1'),
      userMessage('p1', 'hello'),
      stepBegin(0, 1, 's1'),
      contentPart(0, 1, 's1', { type: 'text', text: 'answer' }, 0),
      stepEnd(0, 1, 's1', {
        finishReason: 'end_turn',
        provider: 'my-gateway',
        protocol: 'openai',
        model: 'kimi-k3',
        requestId: 'req_example_1',
      }),
    ];

    expect(fold(records, undefined, true).turns[0]?.items[1]?.debug).toEqual({
      finish_reason: 'end_turn',
      provider: 'my-gateway',
      protocol: 'openai',
      model: 'kimi-k3',
      request_id: 'req_example_1',
    });
  });

  it('keeps visible user content and skill paths while hiding attachment server paths', () => {
    const fileId = 'f_0a1b2c3d-0000-4000-8000-000000000001';
    const state = fold([
      turnPrompt(0, 'p1'),
      record('context.append_message', {
        message: {
          role: 'user',
          id: 'p1',
          origin: {
            kind: 'user',
            clientMetadata: [{ display_text: 'check this diff' }],
            attachments: [{ name: 'notes.md', mediaType: 'text/markdown', size: 4, path: '/home/example/notes.md' }],
            skillActivations: [{ activationId: 'act-1', skillName: 'review', skillArgs: '--deep', skillPath: '/home/example/skills/review' }],
          },
          content: [
            { type: 'text', text: 'full review skill instructions' },
            { type: 'text', text: 'check this diff' },
            { type: 'text', text: 'and this', meta: { source: 'user prompt submit hook' } },
            { type: 'text', text: 'second line' },
            { type: 'text', text: `Attached file "notes.md" (text/markdown, 4 bytes): /home/example/attachments/${fileId}-notes.md — open it with the Read tool` },
            { type: 'text', text: 'Attached file "local.txt" (text/plain, 9 bytes): /home/example/local.txt — open it with the Read tool' },
            { type: 'text', text: '<system>Image compressed to fit model limits: original 3000x2000 image/png -> sent 2000x1333 image/png.</system>' },
            { type: 'text', text: `<video path="/home/example/cache/${fileId}.mp4"></video>` },
          ],
          toolCalls: [],
        },
      }),
    ]);

    const opener = state.turns[0]?.items[0];
    expect(opener).toMatchObject({
      type: 'user_message',
      origin: { kind: 'user' },
      text: 'check this diff\nsecond line',
      attachments: [
        { kind: 'file', file_id: fileId, name: 'notes.md', media_type: 'text/markdown', size: 4, ordinal: 1 },
        { kind: 'file', name: 'local.txt', media_type: 'text/plain', size: 9, ordinal: 2 },
        { kind: 'video', file_id: fileId, ordinal: 3 },
      ],
      skills: [{ name: 'review', path: '/home/example/skills/review', args: '--deep' }],
      metadata: { display_text: 'check this diff' },
    });
    expect(JSON.stringify(opener)).not.toContain('/home/example/notes.md');
    expect(JSON.stringify(opener)).not.toContain('/home/example/local.txt');
  });

  it('maps engine origins to protocol origins and gives system-triggered inputs no prompt ids', () => {
    const state = fold([
      userMessage('k1', 'User activated the skill', {
        kind: 'skill_activation',
        trigger: 'user-slash',
        activationId: 'act-2',
        skillName: 'commit',
        skillArgs: '-m wip',
        skillPath: '/home/example/skills/commit',
      }),
      userMessage('c1', 'Plugin command', {
        kind: 'plugin_command',
        trigger: 'user-slash',
        activationId: 'act-3',
        pluginId: 'example-plugin',
        commandName: 'deploy',
        commandArgs: 'staging',
      }),
      turnPrompt(1, 'p2', { kind: 'retry', trigger: 'provider_error' }),
      userMessage('p2', 'retry the previous request', { kind: 'retry', trigger: 'provider_error' }),
      userMessage('g1', 'Continue working toward the active goal', { kind: 'system_trigger', name: 'goal_continuation' }),
      userMessage(undefined, 'Report back to the parent agent', { kind: 'system_trigger', name: 'subagent' }),
      turnPrompt(2, 'cron-1', { kind: 'cron_job' }),
      userMessage('cron-1', '<cron-fire jobId="job-1" cron="0 3 * * *" recurring="true" coalescedCount="2" stale="false">\n<prompt>\nnightly report\n</prompt>\n</cron-fire>', {
        kind: 'cron_job',
        jobId: 'job-1',
        cron: '0 3 * * *',
        recurring: true,
        coalescedCount: 2,
        stale: false,
      }),
      turnPrompt(6, 'cron-nested', { kind: 'cron_job' }),
      userMessage('cron-nested', '<cron-fire jobId="job-3" cron="0 * * * *" recurring="true" coalescedCount="1" stale="false">\n<prompt>\nSummarize:\n<prompt>\ninner\n</prompt>\n</prompt>\n</cron-fire>', {
        kind: 'cron_job',
        jobId: 'job-3',
        cron: '0 * * * *',
        recurring: true,
      }),
      turnPrompt(3, 'cron-legacy', { kind: 'cron_job' }),
      userMessage('cron-legacy', 'weekly digest', { kind: 'cron_job', jobId: 'job-2', cron: '0 9 * * 1', recurring: true }),
      turnPrompt(4, 'missed', { kind: 'cron_missed' }),
      userMessage('missed', 'missed runs', { kind: 'cron_missed', count: 2 }),
      turnPrompt(5, 'hook-1', { kind: 'hook_result' }),
      userMessage('hook-1', 'hook output', { kind: 'hook_result', event: 'SessionStart' }),
    ]);

    const openers = state.turns.map((turn) => turn.items[0]);
    expect(openers.map((item) => (item?.type === 'user_message' ? [item.origin, item.prompt_ids, item.text] : []))).toEqual([
      [{ kind: 'skill', name: 'commit', path: '/home/example/skills/commit', args: '-m wip' }, ['k1'], 'User activated the skill'],
      [{ kind: 'plugin_command', plugin_id: 'example-plugin', command: 'deploy', args: 'staging' }, ['c1'], 'Plugin command'],
      [{ kind: 'retry' }, [], ''],
      [{ kind: 'goal' }, [], ''],
      [{ kind: 'system' }, [], 'Report back to the parent agent'],
      [{ kind: 'cron', job_id: 'job-1', schedule: '0 3 * * *', recurring: true, coalesced_count: 2, stale: false }, [], 'nightly report'],
      [{ kind: 'cron', job_id: 'job-3', schedule: '0 * * * *', recurring: true, coalesced_count: 1, stale: false }, [], 'Summarize:\n<prompt>\ninner\n</prompt>'],
      [{ kind: 'cron', job_id: 'job-2', schedule: '0 9 * * 1', recurring: true, coalesced_count: 1, stale: false }, [], 'weekly digest'],
      [{ kind: 'system' }, [], 'missed runs'],
      [{ kind: 'hook', hook_event: 'SessionStart' }, [], 'hook output'],
    ]);
  });

  it('shows CLI shell commands as their raw text in ended turns and hides injections', () => {
    const state = fold([
      userMessage(undefined, '<bash-input>\nls\n</bash-input>', { kind: 'shell_command', phase: 'input' }),
      userMessage(undefined, '<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>', { kind: 'shell_command', phase: 'output' }),
      userMessage(undefined, '<system-reminder>', { kind: 'injection', variant: 'example' }),
    ]);

    expect(state.turns.map((turn) => [turn.status, turn.items.map((item) => (item.type === 'user_message' ? [item.origin, item.text] : item.type))])).toEqual([
      ['ended', [[{ kind: 'system' }, '<bash-input>\nls\n</bash-input>']]],
      ['ended', [[{ kind: 'system' }, '<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>']]],
    ]);
    expect(state.openTurnId).toBeUndefined();
  });

  it('maps engine turn ends to outcomes and end reasons', () => {
    const failed = (code: string): Record<string, unknown> => ({ error: { code, message: code, retryable: false } });
    const state = fold([
      turnPrompt(0, 'p0'), userMessage('p0', 'a'), turnEnded(0, 'completed'),
      turnPrompt(1, 'p1'), userMessage('p1', 'b'), turnEnded(1, 'cancelled'),
      turnPrompt(2, 'p2'), userMessage('p2', 'c'), record('turn.cancel', { turnId: 2, target: 'active', reason: 'aborted' }), turnEnded(2, 'cancelled'),
      turnPrompt(3, 'p3'), userMessage('p3', 'd'), turnEnded(3, 'failed', failed('loop.max_steps_exceeded')),
      turnPrompt(4, 'p4'), userMessage('p4', 'e'), turnEnded(4, 'failed', failed('provider.filtered')),
      turnPrompt(5, 'p5'), userMessage('p5', 'f'), turnEnded(5, 'failed', failed('provider.rate_limit')),
      turnPrompt(6, 'p6'), userMessage('p6', 'g'), turnEnded(6, 'blocked'),
      userMessage('p7', 'blocked input'), record('prompt.completed', { promptId: 'p7', reason: 'blocked' }),
    ]);

    expect(state.turns.map((turn) => `${turn.outcome}/${turn.end_reason ?? ''}/${turn.error?.code ?? ''}`)).toEqual([
      'completed//',
      'interrupted/user_cancelled/',
      'interrupted/aborted/',
      'failed/max_steps/loop.max_steps_exceeded',
      'failed/filtered/provider.filtered',
      'failed/error/provider.rate_limit',
      'failed/blocked/',
      'failed/blocked/',
    ]);
  });

  it('gives turns ids that stay stable across a replay and differ after an undo reuses their ordinal', () => {
    const first = [turnPrompt(0, 'p1'), userMessage('p1', 'first'), turnEnded(0, 'completed')];
    const original = fold(first).turns[0]!;
    expect(fold(first).turns[0]?.turn_id).toBe(original.turn_id);

    const afterUndo = fold([turnPrompt(0, 'p2'), userMessage('p2', 'second'), turnEnded(0, 'completed')]).turns[0]!;
    expect(afterUndo.ordinal).toBe(original.ordinal);
    expect(afterUndo.turn_id).not.toBe(original.turn_id);

    const other = createConversationState('agent-other');
    for (const entry of first) applyConversationRecord(other, entry);
    expect(other.turns[0]?.turn_id).not.toBe(original.turn_id);
  });

  it('times reasoning by its streamed block and leaves untimed records without a duration', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'hello'),
      stepBegin(0, 1, 's1'),
      contentPart(0, 1, 's1', { type: 'think', think: 'timed' }, 0, { startedAt: 5_000, durationMs: 1_200 }),
      contentPart(0, 1, 's1', { type: 'think', think: 'untimed' }, 1),
    ]);

    const turn = state.turns[0];
    const stepStart = iso(state.steps[turn!.turn_id]![0]!.startedAt);
    expect(turn?.items[1]).toMatchObject({ type: 'reasoning', created_at: iso(5_000), started_at: iso(5_000), duration_ms: 1_200 });
    expect(turn?.items[2]).toMatchObject({ type: 'reasoning', started_at: stepStart });
    expect(turn?.items[2]).toEqual(expect.not.objectContaining({ duration_ms: expect.anything() }));
  });

  it('places in-turn steers and legacy steer records inside the running turn', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'first'),
      stepBegin(0, 1, 's1'),
      userMessage('p2', 'steer now', { kind: 'user', inTurn: true }),
      record('turn.steer', { turnId: 0, messageId: 'p2', promptIds: ['p2', 'p3'] }),
      record('turn.steer', { input: [{ type: 'text', text: 'legacy steer' }], origin: { kind: 'user' } }),
      userMessage('p4', 'legacy steer'),
      userMessage('s1', 'Skill tool loaded instructions', { kind: 'skill_activation', trigger: 'model-tool', inTurn: true }),
      turnEnded(0, 'completed'),
    ]);

    expect(state.turns).toHaveLength(1);
    expect(shape(state.turns[0])).toEqual(['opener:first', 'steer:steer now', 'steer:legacy steer']);
    expect(state.turns[0]?.items[1]).toMatchObject({ prompt_ids: ['p2', 'p3'] });
  });

  it('keeps task notifications in the running turn and opens a turn for task prompts', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'work'),
      stepBegin(0, 1, 's1'),
      userMessage(undefined, notificationXml('a', '\n<output-file path="/tmp/a.log" bytes="123">\nRead output.\n</output-file>'), { kind: 'task', taskId: 'a' }),
      turnEnded(0, 'completed'),
      turnPrompt(1, undefined, { kind: 'task', taskId: 'b' }),
      userMessage(undefined, notificationXml('b'), { kind: 'task', taskId: 'b' }),
      stepBegin(1, 1, 's2'),
      turnEnded(1, 'completed'),
      userMessage('n-c', `${notificationXml('c')}\n\n${notificationXml('d')}`, { kind: 'task', taskId: 'c' }),
    ]);

    expect(state.turns.map(shape)).toEqual([
      ['opener:work', 'notification:task:a:completed'],
      ['notification:task:b:completed'],
      ['notification:task:c:completed', 'notification:task:d:completed'],
    ]);
    expect(state.turns[1]).toMatchObject({ turn_number: 1, status: 'ended' });
    expect(state.turns[2]).toMatchObject({ status: 'ended', outcome: 'completed' });
    expect(state.turns[2]?.items.map((item) => item.item_id)).toEqual(['n-c', 'n-c:1']);
    expect(state.turns[0]?.items[1]).toMatchObject({ output: { file: '/tmp/a.log', bytes: 123 } });
  });

  it('reads the answer of a background question into structured fields', () => {
    const answer = '\n<answer>\n{"answers":{"Pick one?":"B"},"note":"because"}\n</answer>';
    const state = fold([userMessage(undefined, notificationXml('question-1', answer), { kind: 'task', taskId: 'question-1' })]);

    expect(state.turns[0]?.items[0]).toMatchObject({ type: 'notification', answer: { answers: { 'Pick one?': 'B' }, note: 'because' } });
    expect(state.turns[0]?.items[0]).toEqual(expect.not.objectContaining({ output: expect.anything() }));
  });

  it('attaches an approval to the new call when an ended call of an earlier turn reused its id', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'first'),
      stepBegin(0, 1, 's1'),
      toolCall(0, 1, 's1', 'Bash_1', 'Bash', { command: 'ls' }),
      toolResult('Bash_1', 'ok'),
      turnEnded(0, 'completed'),
      turnPrompt(1, 'p2'),
      userMessage('p2', 'second'),
      stepBegin(1, 1, 's2'),
      record('interaction.request', { id: 'i1', kind: 'approval', toolCallId: 'Bash_1', request: { toolName: 'Bash', turnId: 1 } }),
    ]);

    expect(state.turns[0]?.items[1]).toEqual(expect.not.objectContaining({ interaction_id: expect.anything() }));
    expect(state.turns[1]?.items[1]).toMatchObject({ item_id: 'Bash_1', stage: 'awaiting_approval', interaction_id: 'i1' });
  });

  it('starts a call that reuses an ended call id without that call approval', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'first'),
      stepBegin(0, 1, 's1'),
      record('interaction.request', { id: 'i1', kind: 'approval', toolCallId: 'Bash_1', request: { toolName: 'Bash', turnId: 0 } }),
      record('interaction.resolved', { id: 'i1', response: { decision: 'approved' } }),
      toolCall(0, 1, 's1', 'Bash_1', 'Bash', { command: 'ls' }),
      toolResult('Bash_1', 'ok'),
      turnEnded(0, 'completed'),
      turnPrompt(1, 'p2'),
      userMessage('p2', 'second'),
      stepBegin(1, 1, 's2'),
      toolCall(1, 1, 's2', 'Bash_1', 'Bash', { command: 'pwd' }),
    ]);

    expect(state.turns[0]?.items[1]).toMatchObject({ item_id: 'Bash_1', interaction_id: 'i1' });
    expect(state.turns[1]?.items[1]).toEqual(expect.not.objectContaining({ interaction_id: expect.anything() }));
  });

  it('interrupts a call left without a result and restarts ordinals after a clear', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'first'),
      stepBegin(0, 1, 's1'),
      toolCall(0, 1, 's1', 'call-1', 'Bash', { command: 'ls' }),
      turnEnded(0, 'completed'),
      record('context.clear', {}),
      turnPrompt(1, 'p2'),
      userMessage('p2', 'second'),
    ]);

    expect(state.turns.map((turn) => turn.ordinal)).toEqual([0]);
    const cleared = fold([turnPrompt(0, 'p1'), userMessage('p1', 'first'), stepBegin(0, 1, 's1'), toolCall(0, 1, 's1', 'call-1', 'Bash'), turnEnded(0, 'completed')]);
    expect(cleared.turns[0]?.items[1]).toMatchObject({ item_id: 'call-1', status: 'ended', outcome: 'interrupted' });
  });

  it('attaches interactions recorded before the tool call and subagent links to tool items', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'plan it'),
      stepBegin(0, 1, 's1'),
      record('interaction.request', {
        id: 'i1',
        kind: 'approval',
        toolCallId: 'call-1',
        request: { display: { kind: 'plan_review', plan: '# Plan', path: '/plans/a.md', options: [{ label: 'Go' }, { label: 'Wait', description: 'later' }] } },
      }),
      record('interaction.resolved', { id: 'i1', response: { decision: 'approved', selectedLabel: 'Go' } }),
      toolCall(0, 1, 's1', 'call-1', 'ExitPlanMode'),
      toolCall(0, 1, 's1', 'call-2', 'Agent'),
      record('subagent.spawned', { subagentId: 'agent-0', subagentName: 'explore', parentToolCallId: 'call-2', runInBackground: false, swarmIndex: 1, taskId: 'task-1' }),
      record('subagent.spawned', { subagentId: 'agent-1', subagentName: 'explore', parentToolCallId: 'call-2', runInBackground: true }),
    ]);

    const items = state.turns[0]?.items ?? [];
    expect(items[1]).toMatchObject({
      type: 'tool_call',
      interaction_id: 'i1',
      stage: 'executing',
      display: {
        kind: 'plan_review',
        plan: '# Plan',
        path: '/plans/a.md',
        options: [{ label: 'Go', description: '' }, { label: 'Wait', description: 'later' }],
        review: { state: 'approved', selected_option: 'Go' },
      },
    });
    expect(items[2]).toMatchObject({
      type: 'tool_call',
      agent_refs: [
        { agent_id: 'agent-0', role: 'member', swarm_index: 1, task_id: 'task-1' },
        { agent_id: 'agent-1', role: 'child' },
      ],
    });
  });

  it('reviews a plan as pending while it waits and as rejected with the feedback once answered', () => {
    const records = [
      turnPrompt(0, 'p1'),
      userMessage('p1', 'plan it'),
      stepBegin(0, 1, 's1'),
      toolCall(0, 1, 's1', 'call-1', 'ExitPlanMode'),
      record('interaction.request', { id: 'i1', kind: 'approval', toolCallId: 'call-1', request: { display: { kind: 'plan_review', plan: '# Plan' } } }),
    ];
    const pending = fold(records);
    expect(pending.turns[0]?.items[1]).toMatchObject({ stage: 'awaiting_approval', display: { review: { state: 'pending' } } });

    applyConversationRecord(pending, record('interaction.resolved', { id: 'i1', response: { decision: 'rejected', feedback: 'Cover the error path too.' } }));
    expect(pending.turns[0]?.items[1]).toMatchObject({
      stage: 'executing',
      display: { kind: 'plan_review', plan: '# Plan', options: [], review: { state: 'rejected', feedback: 'Cover the error path too.' } },
    });

    const legacy = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'plan it'),
      stepBegin(0, 1, 's1'),
      toolCall(0, 1, 's1', 'call-1', 'ExitPlanMode'),
      toolResult('call-1', 'Plan saved to: /plans/b.md\n## Approved Plan:\n# Old plan'),
    ]);
    expect(legacy.turns[0]?.items[1]).toMatchObject({
      display: { kind: 'plan_review', plan: '# Old plan', path: '/plans/b.md', review: { state: 'approved' } },
    });
  });

  it('shows completed compactions only, between turns as a system turn and inside a running turn as an item', () => {
    const state = fold([
      record('full_compaction.begin', { source: 'manual', instruction: 'keep the migration notes' }),
      record('context.apply_compaction', { summary: 'short', compactedCount: 4, tokensBefore: 100, tokensAfter: 10 }),
      record('full_compaction.complete', {}),
      turnPrompt(0, 'p1'),
      userMessage('p1', 'go'),
      stepBegin(0, 1, 's1'),
      record('full_compaction.begin', { source: 'auto' }),
      record('full_compaction.cancel', {}),
      record('full_compaction.begin', { source: 'auto' }),
      record('context.apply_compaction', { summary: 'mid-turn', compactedCount: 2, tokensBefore: 90, tokensAfter: 30 }),
      record('full_compaction.complete', {}),
      turnEnded(0, 'completed'),
      record('context.apply_compaction', { summary: 'legacy', compactedCount: 2 }),
    ]);

    const turns = state.turns;
    expect(turns.map((turn) => `${turn.kind}:${turn.status}:${turn.outcome}`)).toEqual([
      'system:ended:completed',
      'agent:ended:completed',
      'system:ended:completed',
    ]);
    expect(turns[0]?.items).toEqual([{
      type: 'system',
      item_id: `${turns[0]!.turn_id}#0`,
      status: 'ended',
      outcome: 'completed',
      created_at: expect.any(String),
      kind: 'compaction',
      trigger: 'manual',
      instruction: 'keep the migration notes',
      tokens_before: 100,
      tokens_after: 10,
      compacted_count: 4,
      summary: 'short',
    }]);
    expect(shape(turns[1])).toEqual(['opener:go', 'compaction']);
    expect(turns[1]?.items[1]).toMatchObject({ trigger: 'auto', summary: 'mid-turn' });
    expect(turns[2]?.items[0]).toMatchObject({ kind: 'compaction', trigger: 'auto', summary: 'legacy' });
  });

  it.each([
    { stored: 'as a message', summary: { role: 'user', content: [{ type: 'text', text: 'kept: the ' }, { type: 'think', think: 'draft' }, { type: 'text', text: 'migration' }] }, shown: 'kept: the migration' },
    { stored: 'as text', summary: 'kept: the migration', shown: 'kept: the migration' },
    { stored: 'as a message without content', summary: { role: 'user' }, contextSummary: 'kept elsewhere', shown: 'kept elsewhere' },
    { stored: 'only as the text given to the model', summary: null, contextSummary: 'kept elsewhere', shown: 'kept elsewhere' },
  ])('adds a summary that an older version stored $stored to the compaction that just completed', ({ summary, contextSummary, shown }) => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'go'),
      turnEnded(0, 'completed'),
      record('full_compaction.begin', { source: 'manual' }),
      record('full_compaction.complete', {}),
      record('context.apply_compaction', { summary, contextSummary, compactedCount: 4, tokensBefore: 100, tokensAfter: 10 }),
    ]);

    expect(state.turns.map((turn) => shape(turn))).toEqual([['opener:go'], ['compaction']]);
    expect(state.turns[1]?.items[0]).toMatchObject({
      kind: 'compaction',
      trigger: 'manual',
      outcome: 'completed',
      summary: shown,
      compacted_count: 4,
      tokens_before: 100,
      tokens_after: 10,
    });
  });

  it('shows a failed compaction with its reason and keeps a later summary out of it', () => {
    const error = {
      code: 'compaction.failed',
      message: 'APIStatusError: 400 Bad Request',
      retryable: false,
      cause: {
        code: 'provider.api_error',
        message: '400 Bad Request',
        retryable: false,
        details: { statusCode: 400, requestId: 'req-1' },
      },
    };
    const state = fold([
      record('full_compaction.begin', { source: 'manual' }),
      record('full_compaction.cancel', { error }),
      turnPrompt(0, 'p1'),
      userMessage('p1', 'go'),
      stepBegin(0, 1, 's1'),
      record('full_compaction.begin', { source: 'auto' }),
      record('full_compaction.cancel', { error: { ...error, message: 'mid-turn refusal' } }),
      turnEnded(0, 'completed'),
      record('context.apply_compaction', { summary: 'legacy', compactedCount: 2 }),
    ]);

    const turns = state.turns;
    expect(turns.map((turn) => `${turn.kind}:${turn.status}:${turn.outcome}`)).toEqual([
      'system:ended:completed',
      'agent:ended:completed',
      'system:ended:completed',
    ]);
    expect(turns[0]?.items).toEqual([{
      type: 'system',
      item_id: `${turns[0]!.turn_id}#0`,
      status: 'ended',
      outcome: 'failed',
      created_at: expect.any(String),
      kind: 'compaction',
      trigger: 'manual',
      error: {
        code: 'compaction.failed',
        message: 'APIStatusError: 400 Bad Request',
        status_code: 400,
        request_id: 'req-1',
        retryable: false,
      },
    }]);
    expect(turns[1]?.items[1]).toMatchObject({
      kind: 'compaction',
      trigger: 'auto',
      outcome: 'failed',
      error: { message: 'mid-turn refusal' },
    });
    expect(turns[2]?.items[0]).toMatchObject({ kind: 'compaction', outcome: 'completed', summary: 'legacy' });
  });

  it('opens a forked conversation with a boundary turn and hides what it inherited', () => {
    const state = fold([
      userMessage('m1', 'inherited question'),
      message('assistant', 'inherited answer'),
      userMessage(undefined, '<system-reminder>side question</system-reminder>', { kind: 'injection', variant: 'btw' }),
      turnPrompt(0, 'p1'),
      userMessage('p1', 'what does this do?'),
      turnEnded(0, 'completed'),
    ], { source: 'btw', forkedFrom: 'main' });

    const turns = state.turns;
    expect(turns.map((turn) => `${turn.kind}:${turn.ordinal}`)).toEqual(['system:0', 'agent:1']);
    expect(turns[0]?.items).toEqual([expect.objectContaining({ type: 'system', kind: 'fork_boundary', source: 'btw', forked_from: { agent_id: 'main' } })]);
    expect(shape(turns[1])).toEqual(['opener:what does this do?']);
    expect(JSON.stringify(turns)).not.toContain('inherited');
  });

  it('keeps the turns of a fork unique and in order when its own turn numbers start from zero', () => {
    const ownIds = [0, 1, 2, 3];
    const state = fold([
      userMessage('inherited', 'inherited prompt'),
      message('assistant', 'inherited answer'),
      ...ownIds.flatMap((id) => [
        turnPrompt(id, `p${id}`),
        userMessage(`p${id}`, `prompt ${id}`),
        message('assistant', `answer ${id}`),
        turnEnded(id, 'completed'),
      ]),
    ], { source: 'fork', forkedFrom: 'main' });

    const turns = state.turns;
    const own = turns.filter((turn) => turn.kind === 'agent');
    expect(own.map((turn) => shape(turn))).toEqual(
      ownIds.map((id) => [`opener:prompt ${id}`, `assistant_message:answer ${id}`]),
    );
    expect(own.map((turn) => turn.turn_number)).toEqual(ownIds);
    expect(new Set(turns.map((turn) => turn.turn_id)).size).toBe(turns.length);
    const ordinals = turns.map((turn) => turn.ordinal);
    expect(ordinals).toEqual(ordinals.toSorted((a, b) => a - b));
    expect(new Set(ordinals).size).toBe(ordinals.length);
  });

  it('reports a turn stopped without a turn.cancel record as cancelled by the user', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'go'),
      stepBegin(0, 1, 's1'),
      stepEnd(0, 1, 's1', { finishReason: 'interrupted' }),
      record('turn.step.interrupted', { turnId: 0, step: 1, stepId: 's1', reason: 'aborted' }),
      turnEnded(0, 'cancelled'),
    ]);

    expect(state.turns[0]).toMatchObject({ status: 'ended', outcome: 'interrupted', end_reason: 'user_cancelled' });
    expect(state.turns[0]?.steps.map((step) => step.outcome)).toEqual(['interrupted']);
  });

  it('keeps the newer turn open when a cancelled turn it interleaved with ends', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'first'),
      stepBegin(0, 1, 's1'),
      record('turn.cancel', { turnId: 0, reason: 'user' }),
      turnPrompt(1, 'p2'),
      userMessage('p2', 'second'),
      stepBegin(0, 2, 's1b'),
      turnEnded(0, 'cancelled'),
      stepBegin(1, 1, 's2'),
      userMessage('steer', 'more', { kind: 'user', inTurn: true }),
    ]);

    expect(state.turns).toHaveLength(2);
    expect(shape(state.turns[1])).toEqual(['opener:second', 'steer:more']);
  });

  it('ends the tool calls a stop cuts short as interrupted and keeps earlier results as they were', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'run them'),
      stepBegin(0, 1, 's1'),
      toolCall(0, 1, 's1', 'Read_0', 'Read', { path: 'a.ts' }),
      toolCall(0, 1, 's1', 'Read_1', 'Read', { path: 'missing.ts' }),
      toolCall(0, 1, 's1', 'Bash_2', 'Bash', { command: 'sleep 60' }),
      toolCall(0, 1, 's1', 'Bash_3', 'Bash', { command: 'make' }),
      toolResult('Read_0', 'file body'),
      toolResult('Read_1', 'file not found', true),
      record('turn.cancel', { turnId: 0, target: 'active', reason: 'user' }),
      toolResult('Bash_2', 'Interrupted by user', true),
      toolResult('Bash_3', 'The user manually interrupted "Bash".', true),
      turnEnded(0, 'cancelled'),
    ]);

    const items = state.turns[0]?.items ?? [];
    expect(state.turns[0]).toMatchObject({ outcome: 'interrupted' });
    expect(items[1]).toMatchObject({ item_id: 'Read_0', outcome: 'completed', output: 'file body' });
    expect(items[2]).toMatchObject({ item_id: 'Read_1', outcome: 'failed', error: 'file not found' });
    expect(items[3]).toMatchObject({ item_id: 'Bash_2', outcome: 'interrupted', error: 'Interrupted by user' });
    expect(items[4]).toMatchObject({ item_id: 'Bash_3', outcome: 'interrupted' });
    expect(items[3]).not.toHaveProperty('output', expect.anything());
  });

  it('keeps tool errors failed when the step failed instead of being stopped', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'run it'),
      stepBegin(0, 1, 's1'),
      toolCall(0, 1, 's1', 'Bash_0', 'Bash', { command: 'make' }),
      record('turn.step.interrupted', { turnId: 0, step: 1, stepId: 's1', reason: 'error' }),
      toolResult('Bash_0', 'Tool "Bash" was aborted', true),
      turnEnded(0, 'failed', { error: { name: 'ProviderError', message: 'boom' } }),
    ]);

    expect(state.turns[0]?.items[1]).toMatchObject({ item_id: 'Bash_0', outcome: 'failed' });
  });

  it('replaces the partial reply of a failed attempt with the attempt that retries its step', () => {
    const failedAttempt = [
      turnPrompt(0, 'p1'),
      userMessage('p1', 'Which regions?'),
      stepBegin(0, 1, 's1'),
      contentPart(0, 1, 's1', { type: 'text', text: 'Affected: eu-west ' }, 0),
      stepEnd(0, 1, 's1', { finishReason: 'error' }),
    ];

    const retried = fold([
      ...failedAttempt,
      stepBegin(0, 1, 's2'),
      contentPart(0, 1, 's2', { type: 'text', text: 'Affected regions are eu-west and us-east.' }, 0),
      stepEnd(0, 1, 's2', { finishReason: 'end_turn' }),
      turnEnded(0, 'completed'),
    ]);
    const exhausted = fold([...failedAttempt, turnEnded(0, 'failed', { error: { name: 'APIConnectionError', message: 'terminated' } })]);

    expect(shape(retried.turns[0])).toEqual(['opener:Which regions?', 'assistant_message:Affected regions are eu-west and us-east.']);
    expect(shape(exhausted.turns[0])).toEqual(['opener:Which regions?', 'assistant_message:Affected: eu-west ']);
  });

  it('keeps the note of a tool result beside its output', () => {
    const note = 'Read image file. Mime type: image/png. Size: 1234 bytes. Original dimensions: 640x480 pixels.';
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'look'),
      stepBegin(0, 1, 's1'),
      toolCall(0, 1, 's1', 'ReadMediaFile_0', 'ReadMediaFile', { path: '/tmp/a.png' }),
      toolCall(0, 1, 's1', 'Read_1', 'Read', { path: 'a.ts' }),
      loop({
        type: 'tool.result',
        toolCallId: 'ReadMediaFile_0',
        result: {
          output: [
            { type: 'text', text: '<image path="/tmp/a.png">' },
            { type: 'text', text: '</image>' },
          ],
          note,
        },
      }),
      toolResult('Read_1', 'file body'),
    ]);

    const items = state.turns[0]?.items ?? [];
    expect(items[1]).toMatchObject({ item_id: 'ReadMediaFile_0', outcome: 'completed', output: '<image path="/tmp/a.png"></image>', note });
    expect(items[2]).toMatchObject({ item_id: 'Read_1', output: 'file body' });
    expect(items[2]).not.toHaveProperty('note', expect.anything());
  });

  it('links each tool call to the task it runs as', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'start the server, audit, and ask'),
      stepBegin(0, 1, 's1'),
      toolCall(0, 1, 's1', 'Bash_0', 'Bash', { command: 'npm run dev', run_in_background: true }),
      record('task.started', { info: { kind: 'process', taskId: 'bash-k3f9', parentToolCallId: 'Bash_0' } }),
      toolCall(0, 1, 's1', 'Agent_1', 'Agent', { prompt: 'audit the docs' }),
      record('task.started', { info: { kind: 'agent', taskId: 'agent-1', parentToolCallId: 'Agent_1' } }),
      toolCall(0, 1, 's1', 'Ask_2', 'AskUserQuestion', { questions: [] }),
      record('task.started', { info: { kind: 'question', taskId: 'question-1', toolCallId: 'Ask_2' } }),
      record('task.started', { info: { kind: 'process', taskId: 'bash-other', parentToolCallId: 'Bash_9' } }),
      toolResult('Bash_0', 'task_id: bash-k3f9\nstatus: running'),
    ]);

    const byId = new Map((state.turns[0]?.items ?? []).map((item) => [item.item_id, item]));
    expect(byId.get('Bash_0')).toMatchObject({ task_id: 'bash-k3f9', outcome: 'completed' });
    expect(byId.get('Agent_1')).toMatchObject({ task_id: 'agent-1' });
    expect(byId.get('Ask_2')).toMatchObject({ task_id: 'question-1' });
    expect([...byId.keys()]).not.toContain('Bash_9');
  });

  it('keeps a running turn open while ownerless messages land beside it', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'work'),
      stepBegin(0, 1, 's1'),
      userMessage(undefined, 'a note from the CLI'),
      userMessage(undefined, 'another note'),
    ]);
    expect(state.turns.map((turn) => turn.status)).toEqual(['running', 'ended', 'ended']);
    expect(state.openTurnId).toBe(state.turns[0]?.turn_id);

    for (const entry of [contentPart(0, 1, 's1', { type: 'text', text: 'done' }, 0), stepEnd(0, 1, 's1'), turnEnded(0, 'completed')]) {
      applyConversationRecord(state, entry);
    }

    expect(state.turns.map((turn) => `${turn.turn_number}:${turn.outcome}`)).toEqual([
      '0:completed',
      'undefined:completed',
      'undefined:completed',
    ]);
    expect(shape(state.turns[0])).toEqual(['opener:work', 'assistant_message:done']);
  });

  it('undoes legacy records at message granularity', () => {
    const state = fold([
      turnPrompt(undefined, undefined),
      userMessage('a', 'first'),
      message('assistant', 'one'),
      turnPrompt(undefined, undefined),
      userMessage('b', 'second'),
      message('assistant', 'two'),
      record('turn.steer', { input: [{ type: 'text', text: 'wait' }], origin: { kind: 'user' } }),
      userMessage('c', 'wait'),
      message('assistant', 'three'),
    ]);
    undoConversationTurns(state, 1);
    undoConversationTurns(state, 1);
    applyConversationRecord(state, turnPrompt(undefined, undefined));
    applyConversationRecord(state, userMessage('d', 'third'));

    expect(state.turns.map(shape)).toEqual([
      ['opener:first', 'assistant_message:one'],
      ['opener:third'],
    ]);
  });

  it('forgets the tool bookkeeping of undone turns so a reused call id starts clean', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'first'),
      turnEnded(0, 'completed'),
      turnPrompt(1, 'p2'),
      userMessage('p2', 'second'),
      stepBegin(1, 1, 's1'),
      toolCall(1, 1, 's1', 'Bash:0', 'Bash', { command: 'ls' }),
      turnEnded(1, 'completed'),
    ]);
    expect(state.tools['Bash:0']).toBeDefined();

    undoConversationTurns(state, 1);

    expect(state.turns).toHaveLength(1);
    expect(state.tools['Bash:0']).toBeUndefined();
  });

  it('folds legacy assistant and tool messages', () => {
    const state = fold([
      turnPrompt(undefined, undefined),
      userMessage('a', 'read it'),
      record('context.append_message', {
        message: {
          role: 'assistant',
          content: [{ type: 'think', think: 'hmm' }, { type: 'text', text: 'reading' }],
          toolCalls: [{ type: 'function', id: 'Read_0', name: 'Read', arguments: '{"path":"a.ts"}' }],
        },
      }),
      record('context.append_message', {
        message: { role: 'tool', toolCallId: 'Read_0', content: [{ type: 'text', text: 'file body' }], isError: true },
      }),
    ]);

    expect(shape(state.turns[0])).toEqual(['opener:read it', 'reasoning:hmm', 'assistant_message:reading', 'tool:Read_0:ended']);
    expect(state.turns[0]?.items[3]).toMatchObject({ input: { path: 'a.ts' }, outcome: 'failed', error: 'file body' });
  });

  it.each([
    { stored: '{"path":"a.ts', shown: '{"path":"a.ts' },
    { stored: null, shown: undefined },
  ])('shows the arguments of a legacy tool call as the model wrote them when they are not JSON: $stored', ({ stored, shown }) => {
    const state = fold([
      turnPrompt(undefined, undefined),
      userMessage('a', 'read it'),
      record('context.append_message', {
        message: { role: 'assistant', content: [], toolCalls: [{ type: 'function', id: 'Read_0', name: 'Read', arguments: stored }] },
      }),
    ]);

    const call = state.turns[0]?.items[1];
    expect(call).toMatchObject({ type: 'tool_call', item_id: 'Read_0', name: 'Read' });
    expect(call).toHaveProperty('input', shown);
  });
});

describe('orphan turns', () => {
  const unfinished = (): WireRecord[] => [
    turnPrompt(1, 'p2'),
    userMessage('p2', 'run it'),
    stepBegin(1, 1, 's1'),
    toolCall(1, 1, 's1', 'call-1', 'Bash', { command: 'ls' }),
    record('interaction.request', { id: 'i1', kind: 'approval', toolCallId: 'call-1', request: {} }),
  ];

  it('ends a running turn nothing runs anymore as aborted, with its items, without touching the input', () => {
    const state = fold([turnPrompt(0, 'p1'), userMessage('p1', 'first'), turnEnded(0, 'completed'), ...unfinished()]);
    const before = structuredClone(state);

    const settled = settleOrphanTurns(state);

    expect(state).toEqual(before);
    expect(settled.turns[1]).toMatchObject({ status: 'ended', outcome: 'interrupted', end_reason: 'aborted', ended_at: iso(state.clock) });
    expect(settled.turns[1]?.items[1]).toMatchObject({ status: 'ended', outcome: 'interrupted', interaction_id: 'i1' });
    expect(settled.openTurnId).toBeUndefined();
  });

  it('ends the last turn of a conversation whose engine never recorded turn ends as completed', () => {
    const settled = settleOrphanTurns(fold(unfinished()));

    expect(settled.turns[0]).toMatchObject({ status: 'ended', outcome: 'completed' });
  });

  it('ends a crashed first turn from the modern engine (carrying trigger) as interrupted', () => {
    const modernFirstTurn: WireRecord[] = [
      record('turn.prompt', { turnId: 0, promptId: 'p1', origin: { kind: 'user' }, input: [], trigger: 'normal' }),
      userMessage('p1', 'first turn crash'),
      stepBegin(0, 1, 's0'),
    ];
    const settled = settleOrphanTurns(fold(modernFirstTurn));

    expect(settled.turns[0]).toMatchObject({ status: 'ended', outcome: 'interrupted', end_reason: 'aborted' });
  });
});

const passThroughBlobs = {
  dehydrateParts: (parts: readonly ContentPart[]) => ({ parts, blobs: [] }),
  writeBlobs: async () => {},
  loadParts: async (parts: readonly ContentPart[]) => parts,
  isBlobRef: (url: string) => url.startsWith('blobref:'),
} as unknown as IAgentBlobService;

function emptyView<T>(): CollectionView<T> {
  return { items: [], records: [], onDidChange: () => ({ dispose: () => {} }) } as unknown as CollectionView<T>;
}

interface FeedHarness {
  readonly bus: EventBusService;
  readonly agentContext: ReturnType<typeof makeAgentScopeContext>['agentContext'];
  readonly dispatcher: EventDispatcherService;
  readonly feed: ConversationFeed;
  readonly events: ConversationEvent[];
  readonly warn: ReturnType<typeof vi.fn>;
  failNextReplay(): void;
  holdNextReplay(): { readonly reached: Promise<void>; readonly release: () => void };
  rewind(length: number): void;
}

function feedHarness(records: readonly WireRecord[], blobs: IAgentBlobService = passThroughBlobs): FeedHarness {
  const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };
  const logger = log as unknown as ILogService;
  const journal = [...records];
  let failReplay = false;
  let hold: { readonly reach: () => void; readonly released: Promise<void> } | undefined;
  const wire = {
    appendRecord: (entry: WireRecord) => {
      journal.push(entry);
    },
    ensureOpened: async () => {},
    flush: async () => {
      const held = hold;
      hold = undefined;
      if (held !== undefined) {
        held.reach();
        await held.released;
      }
    },
    readRestoreChains: () => {
      if (failReplay) {
        failReplay = false;
        throw new Error('wire read failed');
      }
      return { restorable: [...journal], journal: [...journal] };
    },
    readRestorableChain: () => [...journal],
    readJournalChain: () => [...journal],
  } as unknown as IWireService;
  const scope = makeAgentScopeContext({ agentId: 'main', agentScope: 'agents/main' });
  const bus = new EventBusService();
  bus.activateAgent(scope.agentContext);
  const dispatcher = new EventDispatcherService(wire, bus, scope, new AgentStateService(), logger, emptyView(), emptyView());
  const services = new Map<unknown, unknown>([
    [IEventBus, bus],
    [IEventDispatcher, dispatcher],
    [IAgentBlobService, blobs],
    [IAgentLoopService, { snapshot: () => ({ state: 'idle' }) }],
    [ILogService, logger],
  ]);
  const handle = { id: 'main', accessor: { get: (id: unknown) => services.get(id) } } as unknown as IAgentScopeHandle;
  const feed = new ConversationFeed(handle);
  const events: ConversationEvent[] = [];
  feed.subscribe((event) => events.push(event));
  return {
    bus,
    agentContext: scope.agentContext,
    dispatcher,
    feed,
    events,
    warn: log.warn,
    failNextReplay: () => {
      failReplay = true;
    },
    holdNextReplay: () => {
      let reach!: () => void;
      let release!: () => void;
      const reached = new Promise<void>((resolve) => {
        reach = resolve;
      });
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      hold = { reach, released };
      return { reached, release };
    },
    rewind: (length) => {
      journal.splice(length);
    },
  };
}

const prompt = (turnId: number, promptId: string): TurnPrompt =>
  new TurnPrompt({ agentId: 'main', input: [], origin: { kind: 'user' }, promptId, turnId });

const userPrompt = (id: string, text: string): ContextAppendMessage =>
  new ContextAppendMessage({ agentId: 'main', message: { role: 'user', id, content: [{ type: 'text', text }], origin: { kind: 'user' } } });

const loopEvent = (event: LoopRecordedEvent): ContextAppendLoopEvent => new ContextAppendLoopEvent({ agentId: 'main', event });

const emitCore = (h: FeedHarness, event: LoopEmitted): void => {
  h.bus.publish(new CoreLoopEvent({ agentId: 'main', event }), h.agentContext);
};

const streamPart = (
  h: FeedHarness,
  part: StreamedMessagePart,
  options: { turnId?: number; step?: number; block?: number } = {},
): void => {
  emitCore(h, {
    type: 'llm.delta.part',
    turnId: options.turnId ?? 0,
    step: options.step ?? 1,
    block: options.block,
    part,
  });
};

const retryAttempt = (
  h: FeedHarness,
  options: { turnId?: number; step?: number; reason: 'backoff' | 'recovery' },
): void => {
  const turnId = options.turnId ?? 0;
  const step = options.step ?? 1;
  const error = {
    kind: 'rate_limit',
    message: 'rate limited',
    statusCode: 429,
    requestId: null,
    retryAfterMs: null,
    headers: null,
    retryable: true,
  } as const;
  if (options.reason === 'recovery') {
    emitCore(h, { type: 'llm.retry', turnId, step, reason: 'recovery', strategy: 'structure', action: 'strict', error });
  } else {
    emitCore(h, {
      type: 'llm.retry',
      turnId,
      step,
      reason: 'backoff',
      error,
      failedAttempt: 1,
      nextAttempt: 2,
      maxAttempts: 10,
      delayMs: 1,
    });
  }
};

const beginAttempt = (
  h: FeedHarness,
  options: { turnId?: number; step?: number } = {},
): void => {
  const turnId = options.turnId ?? 0;
  const step = options.step ?? 1;
  emitCore(h, {
    type: 'llm.requested',
    turnId,
    step,
    provider: 'testkit',
    model: 'testkit-model',
    systemPromptHash: 'system',
    toolsHash: 'tools',
    messageCount: 1,
    attempt: '2',
  });
};

const frameSummary = (events: readonly FeedEvent[]): unknown[] => {
  const summary: unknown[] = [];
  for (const event of events) {
    if (event.type === 'item.started' || event.type === 'item.ended') {
      summary.push(`${event.type}:${event.item.item_id}`);
      continue;
    }
    if (event.type === 'item.removed') {
      summary.push(`${event.type}:${event.item_id}`);
      continue;
    }
    if (event.type === 'item.delta') {
      summary.push(`${event.type}:${event.item_id}:${event.field}:${event.delta}`);
      continue;
    }
    if (event.type === 'turn.updated') {
      summary.push({
        type: event.type,
        step: event.step === undefined ? undefined : { index: event.step.index, outcome: event.step.outcome },
        retry: event.retry?.attempt,
      });
      continue;
    }
    summary.push(event.type);
  }
  return summary;
};

const updated = (
  fields: Readonly<Record<string, unknown>>,
  output?: { offset: number; text: string },
): ToolUpdated => new ToolUpdated({
  agentId: 'main',
  origin: 'loop',
  turnId: 0,
  toolCallId: 'call-1',
  taskId: 'task-1',
  status: 'running',
  detached: false,
  fields,
  output,
});

const flushed = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function runningTurn(h: FeedHarness): Promise<void> {
  await h.dispatcher.restore();
  await h.feed.ready;
  await h.dispatcher.dispatch(prompt(0, 'p1'));
  await h.dispatcher.dispatch(userPrompt('p1', 'run it'));
  await h.dispatcher.dispatch(loopEvent({ type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }));
  await flushed();
  h.events.length = 0;
}

describe('conversation feed', () => {
  it('publishes turn continuation on live turn.ended frames, REST pages, and replay', async () => {
    const h = feedHarness([]);
    await runningTurn(h);
    await h.dispatcher.dispatch(new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed', continuation: 'turn' }));
    await flushed();
    expect(h.events).toEqual([
      expect.objectContaining({ type: 'turn.ended', turn: expect.objectContaining({ status: 'ended', continuation: 'turn' }) }),
    ]);
    expect((await h.feed.page(undefined, 20)).turns[0]?.continuation).toBe('turn');

    h.events.length = 0;
    await h.dispatcher.dispatch(prompt(1, 'p2'));
    await h.dispatcher.dispatch(userPrompt('p2', 'after background'));
    await h.dispatcher.dispatch(new TurnEnded({ agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' }));
    await flushed();
    expect(h.events.filter((event) => event.type === 'turn.ended')).toEqual([
      expect.objectContaining({ turn: expect.objectContaining({ continuation: 'none' }) }),
    ]);

    h.events.length = 0;
    await h.dispatcher.restore();
    expect(h.events).toEqual([]);
    expect((await h.feed.page(undefined, 20)).turns.map((turn) => turn.continuation)).toEqual(['turn', 'none']);
    h.dispatcher.dispose();
  });

  it('only reuses the historical request ID when its step produced the rated reply', async () => {
    const h = feedHarness([
      turnPrompt(0, 'p0'), userMessage('p0', 'First question'),
      stepBegin(0, 1, 'answer'), contentPart(0, 1, 'answer', { type: 'text', text: 'First answer' }),
      stepEnd(0, 1, 'answer', { finishReason: 'end_turn' }), turnEnded(0, 'completed', { requestId: 'first-request' }),
      turnPrompt(1, 'p1'), userMessage('p1', 'Second question'),
      stepBegin(1, 1, 'explain'), contentPart(1, 1, 'explain', { type: 'text', text: 'I will read the file.' }),
      toolCall(1, 1, 'explain', 'read', 'Read', { path: 'example.txt' }), toolResult('read', 'file content'),
      stepEnd(1, 1, 'explain', { finishReason: 'tool_use' }), stepBegin(1, 2, 'failed'),
      stepEnd(1, 2, 'failed', { finishReason: 'error' }), turnEnded(1, 'failed', { requestId: 'failed-request' }),
      turnPrompt(2, 'p2'), userMessage('p2', 'Third question'), message('assistant', 'Plain answer'),
      turnEnded(2, 'completed', { requestId: 'text-request' }),
      turnPrompt(3, 'p3'), userMessage('p3', 'Fourth question'), message('assistant', 'A previous reply'),
      turnEnded(3, 'failed', { requestId: 'unproven-request' }),
    ]);
    await h.dispatcher.restore();
    await h.feed.ready;
    const [first, second, third, fourth] = h.feed.turns();
    expect(h.feed.feedbackTurn(first!.turn_id, 'answer:0')).toMatchObject({ requestId: 'first-request' });
    expect(h.feed.feedbackTurn(second!.turn_id, 'explain:0')).toEqual({});
    expect(h.feed.feedbackTurn(third!.turn_id)).toMatchObject({ requestId: 'text-request' });
    expect(h.feed.feedbackTurn(fourth!.turn_id)).toEqual({});
    h.dispatcher.dispose();
  });

  it.each([true, false])('preserves only provable reply attribution after undoing a steer (per-step records: %s)', async (perStep) => {
    const first = { step: 1, role: 'step', provider: 'example', model: 'earlier', isKfc: false, requestId: 'first-request' };
    const child = { ...first, role: 'subagent', model: 'helper', requestId: 'child-request' };
    const last = { ...first, step: 2, model: 'later', requestId: 'last-request' };
    const h = feedHarness([
      turnPrompt(0, 'start'), userMessage('start', 'First question'),
      stepBegin(0, 1, 'first'), contentPart(0, 1, 'first', { type: 'text', text: 'First reply' }),
      stepEnd(0, 1, 'first', { finishReason: 'tool_use' }),
      userMessage('followup', 'Follow-up question', { kind: 'user', inTurn: true }),
      stepBegin(0, 2, 'last'), contentPart(0, 2, 'last', { type: 'text', text: 'Last reply' }),
      stepEnd(0, 2, 'last', { finishReason: 'end_turn' }),
      turnEnded(0, 'completed', { requestId: last.requestId, replyModel: last, modelSteps: perStep ? [first, child, last] : undefined }),
    ]);
    await h.dispatcher.restore();
    await h.feed.ready;
    const turnId = h.feed.turns()[0]!.turn_id;
    expect(h.feed.feedbackTurn(turnId, 'last:0')).toMatchObject({ requestId: last.requestId });

    await h.dispatcher.dispatch(new ContextUndo({ agentId: 'main', count: 1 }));

    const retained = perStep ? { requestId: first.requestId, replyModel: first, modelSteps: [first, child] } : {};
    expect(h.feed.feedbackTurn(turnId, 'first:0')).toEqual(retained);
    await h.dispatcher.restore();
    expect(h.feed.feedbackTurn(turnId, 'first:0')).toEqual(retained);
    expect(h.feed.feedbackTurn(turnId, 'last:0')).toBeUndefined();
    h.dispatcher.dispose();
  });

  it('rejects ready when the first replay fails', async () => {
    const h = feedHarness([prompt(0, 'p1').serialize()]);
    h.failNextReplay();
    const ready = expect(h.feed.ready).rejects.toThrow('agent main failed to restore its conversation');

    await expect(h.dispatcher.restore()).rejects.toThrow('wire read failed');

    await ready;
    h.dispatcher.dispose();
  });

  it('keeps streaming after a rerun restore that no undo completion follows, and keeps its conversation when a rerun fails', async () => {
    const h = feedHarness([
      prompt(0, 'p1').serialize(),
      userPrompt('p1', 'first').serialize(),
      new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed' }).serialize(),
    ]);
    await h.dispatcher.restore();
    await h.feed.ready;
    const before = (await h.feed.page(undefined, 20)).turns.map((turn) => turn.turn_id);

    await h.dispatcher.restore();
    expect(h.events).toEqual([]);
    expect((await h.feed.page(undefined, 20)).turns.map((turn) => turn.turn_id)).toEqual(before);
    await h.dispatcher.dispatch(prompt(1, 'p2'));
    await h.dispatcher.dispatch(userPrompt('p2', 'second'));
    await flushed();
    expect(h.events.map((event) => event.type)).toEqual(['turn.started', 'item.ended']);

    const kept = (await h.feed.page(undefined, 20)).turns.map((turn) => turn.turn_id);
    h.failNextReplay();
    h.events.length = 0;
    await expect(h.dispatcher.restore()).rejects.toThrow('wire read failed');
    expect(h.events.map((event) => event.type)).toEqual(['turn.ended']);
    expect(kept).toHaveLength(2);
    expect((await h.feed.page(undefined, 20)).turns.map((turn) => `${turn.turn_id}:${turn.outcome}`)).toEqual([
      `${kept[0]}:completed`,
      `${kept[1]}:interrupted`,
    ]);
    h.events.length = 0;
    await h.dispatcher.dispatch(prompt(2, 'p3'));
    await h.dispatcher.dispatch(userPrompt('p3', 'third'));
    await flushed();
    expect(h.events.map((event) => event.type)).toEqual(['turn.started', 'item.ended']);
    h.dispatcher.dispose();
  });

  it('removes the turns a replay no longer has and every turn on a context clear', async () => {
    const h = feedHarness([
      prompt(0, 'p1').serialize(),
      userPrompt('p1', 'first').serialize(),
      new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed' }).serialize(),
    ]);
    await h.dispatcher.restore();
    await h.feed.ready;
    await h.dispatcher.dispatch(prompt(1, 'p2'));
    await h.dispatcher.dispatch(userPrompt('p2', 'second'));
    await h.dispatcher.dispatch(new TurnEnded({ agentId: 'main', turnId: 1, reason: 'completed' }));
    await flushed();
    const [first, second] = (await h.feed.page(undefined, 20)).turns.map((turn) => turn.turn_id);
    h.events.length = 0;

    h.rewind(3);
    await h.dispatcher.restore();
    expect(h.events).toEqual([{ type: 'turns.removed', turn_ids: [second] }]);
    expect((await h.feed.page(undefined, 20)).turns.map((turn) => turn.turn_id)).toEqual([first]);

    h.events.length = 0;
    await h.dispatcher.dispatch(new ContextClear({ agentId: 'main' }));
    await flushed();
    expect(h.events).toEqual([{ type: 'turns.removed', turn_ids: [first] }]);
    expect((await h.feed.page(undefined, 20)).turns).toEqual([]);
    h.dispatcher.dispose();
  });

  it('gives clients the media of a stored conversation itself instead of the reference it is stored as', async () => {
    const stored = new Map([
      ['blobref:image/png;photo', 'data:image/png;base64,cGhvdG8='],
      ['blobref:video/mp4;clip', 'data:video/mp4;base64,Y2xpcA=='],
      ['blobref:audio/mpeg;voice', 'data:audio/mpeg;base64,dm9pY2U='],
    ]);
    const reads: string[] = [];
    const load = (container: { readonly url: string }) => {
      reads.push(container.url);
      const url = stored.get(container.url);
      if (url === undefined) throw new Error('blob store is unavailable');
      return { ...container, url };
    };
    const blobs = {
      ...passThroughBlobs,
      loadParts: async (parts: readonly ContentPart[]) => parts.map((part): ContentPart => {
        if (part.type === 'image_url') return { ...part, imageUrl: load(part.imageUrl) };
        if (part.type === 'video_url') return { ...part, videoUrl: load(part.videoUrl) };
        return part.type === 'audio_url' ? { ...part, audioUrl: load(part.audioUrl) } : part;
      }),
    } as unknown as IAgentBlobService;
    const h = feedHarness([
      turnPrompt(0, 'p1'),
      message('user', 'look at these', {
        id: 'p1',
        origin: { kind: 'user' },
        content: [
          { type: 'text', text: 'look at these' },
          { type: 'image_url', imageUrl: { url: 'blobref:image/png;photo' } },
          { type: 'video_url', videoUrl: { url: 'blobref:video/mp4;clip' } },
          { type: 'image_url', imageUrl: { url: 'https://example.com/kept.png' } },
        ],
      }),
      stepBegin(0, 1, 's1'),
      toolCall(0, 1, 's1', 'call-1', 'mcp__example__record', {}),
      toolResult('call-1', [
        { type: 'audio_url', audioUrl: { url: 'blobref:audio/mpeg;voice' } },
        { type: 'image_url', imageUrl: { url: 'blobref:image/png;photo' } },
        { type: 'image_url', imageUrl: { url: 'blobref:image/png;unreadable' } },
      ]),
      turnEnded(0, 'completed'),
    ], blobs);
    await h.dispatcher.restore();
    await h.feed.ready;

    const [opener, tool] = (await h.feed.page(undefined, 20)).turns[0]!.items;
    expect(opener).toMatchObject({
      type: 'user_message',
      text: 'look at these',
      attachments: [
        { kind: 'image', url: 'data:image/png;base64,cGhvdG8=', media_type: 'image/png' },
        { kind: 'video', url: 'data:video/mp4;base64,Y2xpcA==', media_type: 'video/mp4' },
        { kind: 'image', url: 'https://example.com/kept.png' },
      ],
    });
    expect(tool).toMatchObject({
      type: 'tool_call',
      media: [
        { kind: 'audio', url: 'data:audio/mpeg;base64,dm9pY2U=', media_type: 'audio/mpeg' },
        { kind: 'image', url: 'data:image/png;base64,cGhvdG8=', media_type: 'image/png' },
        { kind: 'image', url: 'blobref:image/png;unreadable' },
      ],
    });
    expect(reads.toSorted()).toEqual(['blobref:audio/mpeg;voice', 'blobref:image/png;photo', 'blobref:image/png;unreadable', 'blobref:video/mp4;clip']);
    h.dispatcher.dispose();
  });

  it('passes a warning of the agent on to its clients with its code', async () => {
    const h = feedHarness([]);
    await runningTurn(h);
    h.bus.publish(new WarningIssued({ agentId: 'main', message: 'AGENTS.md is over the size limit', code: 'agents-md-oversized' }), h.agentContext);
    expect(h.events).toEqual([
      expect.objectContaining({ type: 'notice', level: 'warning', title: 'AGENTS.md is over the size limit', code: 'agents-md-oversized' }),
    ]);
    h.dispatcher.dispose();
  });

  it('refuses to undo an unknown turn or a turn that does not open with user input', async () => {
    const h = feedHarness([
      prompt(0, 'p1').serialize(),
      new ContextAppendMessage({
        agentId: 'main',
        message: { role: 'user', id: 'g1', content: [{ type: 'text', text: 'continue' }], origin: { kind: 'system_trigger', name: 'goal_continuation' } },
      }).serialize(),
      new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed' }).serialize(),
    ]);
    await h.dispatcher.restore();
    await h.feed.ready;
    const [goal] = h.feed.turns();

    await expect(h.feed.undo('t_missing')).rejects.toMatchObject({ code: 'turn.not_found' });
    await expect(h.feed.undo(goal!.turn_id)).rejects.toMatchObject({ code: 'session.undo_unavailable' });
    h.dispatcher.dispose();
  });

  it('announces a turn before the live items streamed into it and streams text as deltas of its field', async () => {
    const h = feedHarness([]);
    await h.dispatcher.restore();
    await h.feed.ready;

    void h.dispatcher.dispatch(prompt(0, 'p1'));
    void h.dispatcher.dispatch(userPrompt('p1', 'stream'));
    void h.dispatcher.dispatch(loopEvent({ type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }));
    streamPart(h, { type: 'text', text: 'hi' }, { block: 0 });
    streamPart(h, { type: 'text', text: ' there' }, { block: 0 });

    expect(h.events.map((event) => ('item' in event ? `${event.type}:${event.item.item_id}` : event.type))).toEqual([
      'turn.started',
      'item.ended:p1',
      'item.started:s1:0',
      'item.delta',
    ]);
    expect(h.events[3]).toMatchObject({ type: 'item.delta', item_id: 's1:0', field: 'text', delta: ' there' });
    h.dispatcher.dispose();
  });

  it('ends a streamed item once, from the recorded step, with the duration the engine measured, and ignores hidden thinking and media parts', async () => {
    const h = feedHarness([]);
    await runningTurn(h);

    streamPart(h, { type: 'think', think: 'secret draft', hidden: true }, { block: 0 });
    streamPart(h, { type: 'image_url', imageUrl: { url: 'https://example.com/a.png' } }, { block: 1 });
    expect(h.events).toEqual([]);

    streamPart(h, { type: 'think', think: 'plan' }, { block: 0 });
    streamPart(h, { type: 'text', text: 'answer' }, { block: 1 });
    await flushed();
    expect(h.events.map((event) => event.type)).toEqual(['item.started', 'item.started']);

    await h.dispatcher.dispatch(loopEvent({ type: 'content.part', turnId: '0', step: 1, stepUuid: 's1', block: 0, part: { type: 'think', think: 'plan' }, startedAt: 1_000, durationMs: 1_500 }));
    await h.dispatcher.dispatch(loopEvent({ type: 'content.part', turnId: '0', step: 1, stepUuid: 's1', block: 1, part: { type: 'text', text: 'answer' } }));
    await flushed();

    const ended = h.events.flatMap((event) => (event.type === 'item.ended' && 'item' in event ? [event.item] : []));
    expect(ended.map((item) => item.item_id)).toEqual(['s1:0', 's1:1']);
    expect(ended[0]).toMatchObject({ type: 'reasoning', duration_ms: 1_500 });
    h.dispatcher.dispose();
  });

  it('drops partial live items immediately on llm.retry and reuses the logical step id across attempts', async () => {
    const h = feedHarness([]);
    await runningTurn(h);

    streamPart(h, { type: 'text', text: 'Affected: eu-west ' }, { block: 0 });
    streamPart(h, { type: 'function', id: 'call-retry', name: 'Bash', arguments: '{"command":', _streamIndex: 0 });
    streamPart(h, { type: 'tool_call_part', index: 0, argumentsPart: '"ls"}', toolCallId: 'call-retry' });

    retryAttempt(h, { reason: 'backoff' });

    expect(frameSummary(h.events)).toEqual([
      'item.started:s1:0',
      'item.started:call-retry',
      'item.delta:call-retry:input_text:"ls"}',
      'item.removed:s1:0',
      'item.removed:call-retry',
    ]);

    streamPart(h, { type: 'tool_call_part', index: 0, argumentsPart: 'ignored-after-retry' });
    await flushed();
    expect(frameSummary(h.events.slice(5))).toEqual([
      { type: 'turn.updated', step: undefined, retry: 1 },
    ]);

    beginAttempt(h);
    streamPart(h, { type: 'text', text: 'Affected regions are eu-west and us-east.' }, { block: 0 });
    await h.dispatcher.dispatch(loopEvent({ type: 'content.part', turnId: '0', step: 1, stepUuid: 's1', block: 0, part: { type: 'text', text: 'Affected regions are eu-west and us-east.' } }));
    await h.dispatcher.dispatch(loopEvent({ type: 'step.end', uuid: 's1', turnId: '0', step: 1, finishReason: 'end_turn' }));
    await h.dispatcher.dispatch(new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed' }));
    await flushed();

    expect(frameSummary(h.events.slice(6))).toEqual([
      { type: 'turn.updated', step: undefined, retry: undefined },
      'item.started:s1:0',
      'item.ended:s1:0',
      'item.updated',
      { type: 'turn.updated', step: { index: 1, outcome: 'completed' }, retry: undefined },
      'turn.ended',
    ]);
    const page = (await h.feed.page(undefined, 20)).turns;
    expect(page[0]?.items.map((item) => item.item_id)).toEqual(['p1', 's1:0']);
    expect(page[0]?.retry).toBeUndefined();

    const replayed = feedHarness([
      prompt(0, 'p1').serialize(),
      userPrompt('p1', 'run it').serialize(),
      loopEvent({ type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }).serialize(),
      loopEvent({ type: 'step.end', uuid: 's1', turnId: '0', step: 1, finishReason: 'error' }).serialize(),
      loopEvent({ type: 'step.begin', uuid: 's2', turnId: '0', step: 1 }).serialize(),
      loopEvent({ type: 'content.part', turnId: '0', step: 1, stepUuid: 's2', block: 0, part: { type: 'text', text: 'Affected regions are eu-west and us-east.' } }).serialize(),
      loopEvent({ type: 'step.end', uuid: 's2', turnId: '0', step: 1, finishReason: 'end_turn' }).serialize(),
      new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed' }).serialize(),
    ]);
    await replayed.dispatcher.restore();
    await replayed.feed.ready;
    expect(replayed.events).toEqual([]);
    const [replayedTurn] = (await replayed.feed.page(undefined, 20)).turns;
    expect(replayedTurn).toMatchObject({ status: 'ended', outcome: 'completed' });
    expect(replayedTurn?.retry).toBeUndefined();
    expect(replayedTurn?.items.map((item) => item.item_id)).toEqual(['p1', 's2:0']);
    expect(replayedTurn?.items.map((item) => 'text' in item ? item.text : '')).toEqual(['run it', 'Affected regions are eu-west and us-east.']);
    expect(replayedTurn?.steps.map((step) => [step.index, step.outcome, step.finish_reason])).toEqual([[1, 'completed', 'end_turn']]);
    replayed.dispatcher.dispose();
    h.dispatcher.dispose();
  });

  it('resets partial live items on a recovery retry without emitting a backoff retry frame', async () => {
    const h = feedHarness([]);
    await runningTurn(h);

    streamPart(h, { type: 'text', text: 'partial before recovery' }, { block: 0 });
    retryAttempt(h, { reason: 'recovery' });
    await flushed();

    expect(frameSummary(h.events)).toEqual([
      'item.started:s1:0',
      'item.removed:s1:0',
    ]);

    beginAttempt(h);
    streamPart(h, { type: 'text', text: 'recovered' }, { block: 0 });
    await flushed();

    expect(frameSummary(h.events.slice(2))).toEqual(['item.started:s1:0']);
    expect((await h.feed.page(undefined, 20)).turns[0]?.items.map((item) => item.item_id)).toEqual(['p1', 's1:0']);
    h.dispatcher.dispose();
  });

  it('routes tool_call_part continuations by toolCallId and drops fragments without one', async () => {
    const h = feedHarness([]);
    await runningTurn(h);

    streamPart(h, { type: 'tool_call_part', index: 7, argumentsPart: 'orphan' });
    streamPart(h, { type: 'function', id: 'call-a', name: 'Bash', arguments: null, _streamIndex: 0 });
    streamPart(h, { type: 'function', id: 'call-b', name: 'Read', arguments: '{"path":', _streamIndex: 1 });
    streamPart(h, { type: 'tool_call_part', index: 0, argumentsPart: '{"command":"ls"}', toolCallId: 'call-a' });
    streamPart(h, { type: 'tool_call_part', index: 1, argumentsPart: '"a.ts"}', toolCallId: 'call-b' });

    expect(frameSummary(h.events)).toEqual([
      'item.started:call-a',
      'item.started:call-b',
      'item.delta:call-a:input_text:{"command":"ls"}',
      'item.delta:call-b:input_text:"a.ts"}',
    ]);

    emitCore(h, { type: 'step.ended', turnId: 0, step: 1, outcome: { type: 'continue' } });
    await h.dispatcher.dispatch(loopEvent({ type: 'step.end', uuid: 's1', turnId: '0', step: 1, finishReason: 'tool_use' }));
    emitCore(h, { type: 'step.started', turnId: 0, step: 2, stepId: 's2' });
    await h.dispatcher.dispatch(loopEvent({ type: 'step.begin', uuid: 's2', turnId: '0', step: 2 }));
    await flushed();
    h.events.length = 0;

    streamPart(h, { type: 'tool_call_part', index: 0, argumentsPart: 'stale-step' }, { step: 2 });
    expect(h.events).toEqual([]);

    streamPart(h, { type: 'function', id: 'call-c', name: 'Bash', arguments: null, _streamIndex: 0 }, { step: 2 });
    emitCore(h, { type: 'turn.ended', promptIds: [], turnId: 0, outcome: { type: 'done' } });
    await h.dispatcher.dispatch(new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed' }));
    await flushed();

    await h.dispatcher.dispatch(prompt(1, 'p2'));
    await h.dispatcher.dispatch(userPrompt('p2', 'next turn'));
    emitCore(h, { type: 'step.started', turnId: 1, step: 1, stepId: 's3' });
    await h.dispatcher.dispatch(loopEvent({ type: 'step.begin', uuid: 's3', turnId: '1', step: 1 }));
    await flushed();
    h.events.length = 0;

    streamPart(h, { type: 'tool_call_part', index: 0, argumentsPart: 'stale-turn' }, { turnId: 1, step: 1 });
    expect(h.events).toEqual([]);
    h.dispatcher.dispose();
  });

  it('announces the task a running tool call starts', async () => {
    const h = feedHarness([]);
    await runningTurn(h);
    await h.dispatcher.dispatch(loopEvent({ type: 'tool.call', stepUuid: 's1', toolCallId: 'call-1', name: 'Bash', args: { command: 'npm test' }, turnId: '0', step: 1 }));
    await flushed();
    const info = { kind: 'process', taskId: 'bash-p81', parentToolCallId: 'call-1' } as unknown as AgentTaskInfo;
    await h.dispatcher.dispatch(new TaskStarted({ agentId: 'main', info }));
    await flushed();

    expect(h.events.at(-1)).toMatchObject({ type: 'item.updated', item_id: 'call-1', set: { task_id: 'bash-p81' } });
  });

  it('delivers the pending OAuth URL both live and on reconnect without retaining it on completion', async () => {
    const h = feedHarness([]);
    await runningTurn(h);
    const display = { kind: 'generic', summary: 'Authenticate example', detail: { kind: 'mcp_oauth', serverName: 'example' } } as const;
    await h.dispatcher.dispatch(loopEvent({ type: 'tool.call', stepUuid: 's1', toolCallId: 'call-1', name: 'mcp__example__authenticate', args: {}, display, turnId: '0', step: 1 }));
    await flushed();
    const request = { waitId: 'wait-1', serverName: 'example', authorizationUrl: 'https://auth.example.test/authorize?state=test', expiresAt: Date.now() + 60_000 };
    const fields = { 'mcp.oauth.authorization_url': request };
    await h.dispatcher.dispatch(updated(fields));
    await h.dispatcher.dispatch(updated({ ...fields, status: 'Waiting for callback' }));
    expect(h.events).toContainEqual(expect.objectContaining({ type: 'item.updated', item_id: 'call-1', set: { fields } }));
    expect((await h.feed.page(undefined, 20)).turns[0]?.items[1]).toMatchObject({ status: 'running', display, fields });
    await h.dispatcher.dispatch(loopEvent({ type: 'tool.result', toolCallId: 'call-1', result: { output: 'Connected' } }));
    await flushed();
    const ended = (await h.feed.page(undefined, 20)).turns[0]?.items[1];
    expect(ended).toMatchObject({ status: 'ended', display });
    expect(JSON.stringify(ended)).not.toContain(request.authorizationUrl);
    h.dispatcher.dispose();
  });

  it('streams a tool call through its stages, input, output and fields', async () => {
    const h = feedHarness([]);
    await runningTurn(h);

    const display = { kind: 'command', command: 'ls' } as const;
    streamPart(h, { type: 'function', id: 'call-1', name: 'Bash', arguments: '{"command":', _streamIndex: 0 });
    streamPart(h, { type: 'tool_call_part', index: 0, argumentsPart: '"ls"}', toolCallId: 'call-1' });
    await h.dispatcher.dispatch(new InteractionRequestEvent({
      agentId: 'main',
      id: 'i1',
      kind: 'approval',
      toolCallId: 'call-1',
      request: { toolCallId: 'call-1', toolName: 'Bash', action: 'run', display, turnId: 0 },
    }));
    await flushed();
    await h.dispatcher.dispatch(new InteractionResolvedEvent({ agentId: 'main', id: 'i1', response: { decision: 'approved' } }));
    await flushed();
    await h.dispatcher.dispatch(loopEvent({ type: 'tool.call', stepUuid: 's1', toolCallId: 'call-1', name: 'Bash', args: { command: 'ls' }, display, turnId: '0', step: 1 }));
    await flushed();
    await h.dispatcher.dispatch(updated({}, { offset: 0, text: 'a\n' }));
    await h.dispatcher.dispatch(updated({}, { offset: 0, text: 'a\n' }));
    await h.dispatcher.dispatch(updated({}, { offset: 2, text: 'b\n' }));
    await h.dispatcher.dispatch(updated({ progress: { percent: 40, text: 'copying' } }));
    await h.dispatcher.dispatch(updated({ progress: { percent: 40, text: 'copying' }, status: 'verifying' }));
    await h.dispatcher.dispatch(updated({ progress: { percent: 40, text: 'copying' }, status: 'verifying', 'example.kind': { url: 'https://example.com/auth' } }));
    const midway = (await h.feed.page(undefined, 20)).turns[0]?.items[1];

    const tool = { turn_id: expect.any(String), item_id: 'call-1' };
    expect(h.events).toMatchObject([
      { type: 'item.started', item: { item_id: 'call-1', type: 'tool_call', status: 'running', stage: 'input', name: 'Bash', input_text: '{"command":' } },
      { type: 'item.delta', ...tool, field: 'input_text', delta: '"ls"}' },
      { type: 'item.updated', ...tool, set: { stage: 'awaiting_approval', interaction_id: 'i1', display } },
      { type: 'item.updated', ...tool, set: { stage: 'executing' } },
      { type: 'item.updated', ...tool, set: { input: { command: 'ls' } } },
      { type: 'item.updated', ...tool, set: { fields: {} } },
      { type: 'item.delta', ...tool, field: 'output', delta: 'a\n' },
      { type: 'item.delta', ...tool, field: 'output', delta: 'b\n' },
      { type: 'item.updated', ...tool, set: { fields: { progress: { percent: 40, text: 'copying' } } } },
      { type: 'item.updated', ...tool, set: { fields: { progress: { percent: 40, text: 'copying' }, status: 'verifying' } } },
      { type: 'item.updated', ...tool, set: { fields: { progress: { percent: 40, text: 'copying' }, status: 'verifying', 'example.kind': { url: 'https://example.com/auth' } } } },
    ]);
    expect(Object.keys((h.events[3] as { set: object }).set)).toEqual(['stage']);
    expect(Object.keys((h.events[4] as { set: object }).set)).toEqual(['input']);
    expect(midway).toMatchObject({
      stage: 'executing',
      output: 'a\nb\n',
      fields: { status: 'verifying', 'example.kind': { url: 'https://example.com/auth' } },
    });

    await h.dispatcher.dispatch(loopEvent({ type: 'tool.result', toolCallId: 'call-1', result: { output: 'done' } }));
    await flushed();
    const ended = (h.events.at(-1) as { item: ConversationItem }).item;
    expect(ended).toMatchObject({ type: 'tool_call', status: 'ended', outcome: 'completed', output: 'done', interaction_id: 'i1' });
    expect(ended).not.toHaveProperty('stage', expect.anything());
    expect(ended).not.toHaveProperty('fields', expect.anything());

    const replayed = feedHarness([
      prompt(0, 'p1').serialize(),
      userPrompt('p1', 'run it').serialize(),
      loopEvent({ type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }).serialize(),
      loopEvent({ type: 'tool.call', stepUuid: 's1', toolCallId: 'call-1', name: 'Bash', args: { command: 'ls' }, display, turnId: '0', step: 1 }).serialize(),
      loopEvent({ type: 'tool.result', toolCallId: 'call-1', result: { output: 'done' } }).serialize(),
      new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed' }).serialize(),
    ]);
    await replayed.dispatcher.restore();
    await replayed.feed.ready;
    const reloaded = (await replayed.feed.page(undefined, 20)).turns[0]?.items.find((item) => item.item_id === 'call-1');
    expect(reloaded).toMatchObject({ status: 'ended', output: 'done' });
    expect(reloaded).not.toHaveProperty('fields');
    expect(replayed.events.filter((event) => event.type === 'item.delta' && event.field === 'output')).toEqual([]);
    replayed.dispatcher.dispose();
    h.dispatcher.dispose();
  });

  it('keeps a page within 1 MiB by dropping its oldest turns and always keeps the newest turn', async () => {
    const turnRecords = (turnId: number, text: string): WireRecord[] => [
      prompt(turnId, `p${turnId}`).serialize(),
      userPrompt(`p${turnId}`, text).serialize(),
      new TurnEnded({ agentId: 'main', turnId, reason: 'completed' }).serialize(),
    ];
    const large = feedHarness([0, 1, 2].flatMap((turnId) => turnRecords(turnId, `${turnId}:${'x'.repeat(400 * 1024)}`)));
    await large.dispatcher.restore();
    await large.feed.ready;

    const page = await large.feed.page(undefined, 10);
    expect(page.turns.map((turn) => turn.ordinal)).toEqual([1, 2]);
    expect(page.has_more).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(1024 * 1024);
    large.dispatcher.dispose();

    const huge = feedHarness(turnRecords(0, 'y'.repeat(1200 * 1024)));
    await huge.dispatcher.restore();
    await huge.feed.ready;
    expect(await huge.feed.page(undefined, 10)).toMatchObject({ turns: [{ ordinal: 0 }], has_more: false });
    huge.dispatcher.dispose();
  });

  it('does not mark a failed notification-opened turn as a trailing rejected prompt', () => {
    const state = fold([
      turnPrompt(0, 'notif-p1', { kind: 'background_task', taskId: 'bg-1' }),
      userMessage('notif-p1', notificationXml('bg-1'), { kind: 'background_task', taskId: 'bg-1' }),
      turnEnded(0, 'failed'),
      record('prompt.completed', { promptId: 'notif-p1', reason: 'failed' }),
    ]);
    expect(state.trailingRejectedPrompt).toBe(false);
    expect(state.turns[0]).toMatchObject({ status: 'ended', outcome: 'failed' });

    const rejected = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'work'),
      turnEnded(0, 'failed'),
      record('prompt.completed', { promptId: 'p2', reason: 'blocked' }),
    ]);
    expect(rejected.trailingRejectedPrompt).toBe(true);
  });

  it('shows a blocked turn without a prompt record as an ended blocked turn carrying the hook reason and its prompt ids', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'work'),
      turnEnded(0, 'completed'),
      record('turn.ended', {
        turnId: 1,
        reason: 'blocked',
        error: { code: 'prompt.blocked', message: 'no secrets allowed', name: 'Error2', retryable: false },
        continuation: 'none',
        promptIds: ['p2'],
      }),
      record('prompt.completed', { promptId: 'p2', reason: 'blocked' }),
      turnPrompt(2, 'p3'),
      userMessage('p3', 'next'),
      turnEnded(2, 'completed'),
    ]);

    expect(state.turns.map((turn) => [turn.turn_number, turn.outcome, turn.end_reason])).toEqual([
      [0, 'completed', undefined],
      [1, 'failed', 'blocked'],
      [2, 'completed', undefined],
    ]);
    expect(state.turns[1]).toMatchObject({
      status: 'ended',
      prompt_ids: ['p2'],
      error: { code: 'prompt.blocked', message: 'no secrets allowed' },
      continuation: 'none',
      items: [],
    });
    expect(state.anchors).toHaveLength(2);
  });

  it('shows a prompt whose hook gate failed before its turn as an ended failed turn carrying the hook error and its prompt ids', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'work'),
      turnEnded(0, 'completed'),
      record('turn.ended', {
        turnId: 1,
        reason: 'failed',
        error: { code: 'internal', message: 'gate exploded', name: 'Error2', retryable: false },
        continuation: 'none',
        promptIds: ['p2'],
      }),
      record('prompt.completed', { promptId: 'p2', reason: 'failed' }),
    ]);

    expect(state.turns.map((turn) => [turn.turn_number, turn.outcome, turn.end_reason])).toEqual([
      [0, 'completed', undefined],
      [1, 'failed', 'error'],
    ]);
    expect(state.turns[1]).toMatchObject({
      status: 'ended',
      prompt_ids: ['p2'],
      error: { message: 'gate exploded' },
      items: [],
    });
    expect(state.trailingRejectedPrompt).toBe(true);
    expect(state.anchors).toHaveLength(1);
  });

  it('keeps a blocked turn that carried no prompt out of the conversation', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'work'),
      turnEnded(0, 'completed'),
      record('turn.ended', {
        turnId: 1,
        reason: 'blocked',
        error: { code: 'prompt.blocked', message: 'no secrets allowed', name: 'Error2', retryable: false },
        continuation: 'none',
        promptIds: [],
      }),
    ]);

    expect(state.turns).toHaveLength(1);
    expect(state.turns[0]).toMatchObject({ outcome: 'completed' });
    expect(state.trailingRejectedPrompt).toBe(false);
  });

  it('marks a trailing blocked turn as not continuable and undoes it together with the real turn before it', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'work'),
      turnEnded(0, 'completed'),
      record('turn.ended', { turnId: 1, reason: 'blocked', promptIds: ['p2'] }),
    ]);
    expect(state.trailingRejectedPrompt).toBe(true);

    undoConversationTurns(state, 1);
    expect(state.turns).toEqual([]);
    expect(state.trailingRejectedPrompt).toBe(false);
  });

  it('does not mark a failed injection-opened or injection-steered turn as a trailing rejected prompt', () => {
    const opened = fold([
      record('turn.prompt', {
        turnId: 2,
        promptId: 'wake-1',
        origin: { kind: 'injection', variant: 'tower_inbox' },
        input: [],
        trigger: 'notify',
      }),
      userMessage('wake-1', '1 new tower inbox message', { kind: 'injection', variant: 'tower_inbox' }),
      stepBegin(2, 1, 's-wake'),
      turnEnded(2, 'failed', { error: { code: 'provider.connection_error', message: 'fetch failed', retryable: true } }),
      record('prompt.completed', { promptId: 'wake-1', reason: 'failed' }),
    ]);
    expect(opened.trailingRejectedPrompt).toBe(false);
    expect(opened.turns.at(-1)).toMatchObject({ status: 'ended', outcome: 'failed', items: [] });

    applyConversationRecord(opened, record('prompt.completed', { promptId: 'wake-2', reason: 'failed' }));
    expect(opened.trailingRejectedPrompt).toBe(true);

    const steered = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'work'),
      stepBegin(0, 1, 's1'),
      userMessage('wake-2', 'tower inbox steer', { kind: 'injection', variant: 'tower_inbox_steer' }),
      turnEnded(0, 'failed'),
      record('prompt.completed', { promptId: 'p1', reason: 'failed' }),
      record('prompt.completed', { promptId: 'wake-2', reason: 'failed' }),
    ]);
    expect(steered.trailingRejectedPrompt).toBe(false);
  });

  it('keeps a failed continuation turn continuable while rejecting subsequent failed submissions', () => {
    const continuedFailed = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'work'),
      turnEnded(0, 'cancelled'),
      record('turn.prompt', {
        turnId: 1,
        promptId: undefined,
        origin: { kind: 'injection', variant: 'turn_continue', ownerPromptId: 'p1' },
        input: [],
        trigger: 'continue',
      }),
      loop({ type: 'step.begin', uuid: 'step-c1', turnId: '1', step: 1 }),
      turnEnded(1, 'failed'),
      record('prompt.completed', { promptId: 'generated-waiter-1', reason: 'failed' }),
    ]);
    expect(continuedFailed.trailingRejectedPrompt).toBe(false);
    expect(continuedFailed.turns.at(-1)).toMatchObject({ status: 'ended', outcome: 'failed' });

    const subsequentGateFailure = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'work'),
      turnEnded(0, 'cancelled'),
      record('turn.prompt', {
        turnId: 1,
        promptId: undefined,
        origin: { kind: 'injection', variant: 'turn_continue', ownerPromptId: 'p1' },
        input: [],
        trigger: 'continue',
      }),
      loop({ type: 'step.begin', uuid: 'step-c1', turnId: '1', step: 1 }),
      turnEnded(1, 'failed'),
      record('prompt.completed', { promptId: 'generated-waiter-1', reason: 'failed' }),
      record('prompt.completed', { promptId: 'p2', reason: 'failed' }),
    ]);
    expect(subsequentGateFailure.trailingRejectedPrompt).toBe(true);

    const crashedContinuation = settleOrphanTurns(
      fold([
        turnPrompt(0, 'p1'),
        userMessage('p1', 'work'),
        turnEnded(0, 'cancelled'),
        record('turn.prompt', {
          turnId: 1,
          promptId: undefined,
          origin: { kind: 'injection', variant: 'turn_continue', ownerPromptId: 'p1' },
          input: [],
          trigger: 'continue',
        }),
        loop({ type: 'step.begin', uuid: 'step-c1', turnId: '1', step: 1 }),
      ]),
    );
    applyConversationRecord(crashedContinuation, record('prompt.completed', { promptId: 'p2', reason: 'failed' }));
    expect(crashedContinuation.trailingRejectedPrompt).toBe(true);

    const cancelledContinuationThenGateFailure = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'work'),
      turnEnded(0, 'cancelled'),
      record('turn.prompt', {
        turnId: 1,
        promptId: undefined,
        origin: { kind: 'injection', variant: 'turn_continue', ownerPromptId: 'p1' },
        input: [],
        trigger: 'continue',
      }),
      loop({ type: 'step.begin', uuid: 'step-c1', turnId: '1', step: 1 }),
      turnEnded(1, 'cancelled'),
      record('prompt.completed', { promptId: 'p2', reason: 'failed' }),
    ]);
    expect(cancelledContinuationThenGateFailure.trailingRejectedPrompt).toBe(true);
  });
});

describe('model context for the debug view', () => {
  const tools = [{ name: 'Lookup', description: 'Look up a value.', parameters: { type: 'object' } }];
  const reminder = (text: string, variant: string): WireRecord => userMessage(undefined, text, { kind: 'injection', variant });
  const contextOf = (state: ConversationState, index: number): unknown[] =>
    (state.modelContext[state.turns[index]!.turn_id] ?? []).map(({ at, item }) => [at, item.source, item.name, item.text]);
  const injection = (text: string): ContextAppendMessage =>
    new ContextAppendMessage({
      agentId: 'main',
      message: { role: 'user', content: [{ type: 'text', text }], origin: { kind: 'injection', variant: 'plan_mode' } },
    });
  const removals = (events: readonly FeedEvent[]): unknown[] =>
    frameSummary(events).filter((frame) => typeof frame === 'string' && frame.startsWith('item.removed'));

  it('records what the model received but the chat hides at the place the model received it', () => {
    const state = fold([
      reminder('session start', 'session_start'),
      turnPrompt(0, 'p1'),
      userMessage('p1', 'hello'),
      reminder('plan mode', 'plan_mode'),
      stepBegin(0, 1, 's1'),
      contentPart(0, 1, 's1', { type: 'text', text: 'loading' }, 0),
      stepEnd(0, 1, 's1', { finishReason: 'tool_use' }),
      userMessage('k1', 'review instructions', {
        kind: 'skill_activation',
        trigger: 'model-tool',
        activationId: 'act-1',
        skillName: 'review',
        skillPath: '/home/example/skills/review',
        inTurn: true,
      }),
      record('context.append_message', {
        message: { role: 'system', content: [{ type: 'text', text: '<tools_added>Lookup</tools_added>' }], tools, toolCalls: [] },
      }),
      userMessage(undefined, 'the stop hook asked to continue', { kind: 'system_trigger', name: 'stop_hook' }),
      turnEnded(0, 'completed'),
    ]);

    const turn = state.turns[0]!;
    expect(shape(turn)).toEqual(['opener:hello', 'assistant_message:loading']);
    expect(contextOf(state, 0)).toEqual([
      [0, 'reminder', 'session_start', 'session start'],
      [1, 'reminder', 'plan_mode', 'plan mode'],
      [2, 'skill', 'review', 'review instructions'],
      [2, 'tool_schema', undefined, '<tools_added>Lookup</tools_added>'],
      [2, 'trigger', 'stop_hook', 'the stop hook asked to continue'],
    ]);
    const entries = state.modelContext[turn.turn_id]!;
    expect(entries[2]?.item).toMatchObject({ type: 'model_context', status: 'ended', path: '/home/example/skills/review' });
    expect(entries[3]?.item.tools).toEqual(tools);
    expect(withModelContext(turn, entries).items.map((item) => item.item_id)).toEqual([
      'ctx_0',
      'p1',
      'ctx_1',
      's1:0',
      'ctx_2',
      'ctx_3',
      'ctx_4',
    ]);
  });

  it('splits out the skill and hook text bundled into a prompt and the text behind system-triggered openers', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      record('context.append_message', {
        message: {
          role: 'user',
          id: 'p1',
          origin: { kind: 'user', skillActivations: [{ activationId: 'act-1', skillName: 'review', skillPath: '/home/example/skills/review' }] },
          content: [
            { type: 'text', text: 'full review skill instructions' },
            { type: 'text', text: 'check this diff' },
            { type: 'text', text: 'and this', meta: { source: 'user prompt submit hook' } },
          ],
          toolCalls: [],
        },
      }),
      turnEnded(0, 'completed'),
      turnPrompt(1, 'p2', { kind: 'retry', trigger: 'provider_error' }),
      userMessage('p2', 'retry the previous request', { kind: 'retry', trigger: 'provider_error' }),
      turnEnded(1, 'completed'),
      userMessage('g1', 'Continue working toward the active goal', { kind: 'system_trigger', name: 'goal_continuation' }),
      userMessage(undefined, 'Report back to the parent agent', { kind: 'system_trigger', name: 'subagent' }),
    ]);

    expect(state.turns.map(shape)).toEqual([['opener:check this diff'], ['opener:'], ['opener:'], ['opener:Report back to the parent agent']]);
    expect(contextOf(state, 0)).toEqual([
      [1, 'skill', 'review', 'full review skill instructions'],
      [1, 'hook', 'UserPromptSubmit', 'and this'],
    ]);
    expect(state.modelContext[state.turns[0]!.turn_id]?.[0]?.item.path).toBe('/home/example/skills/review');
    expect(contextOf(state, 1)).toEqual([[1, 'trigger', 'retry', 'retry the previous request']]);
    expect(contextOf(state, 2)).toEqual([[1, 'trigger', 'goal_continuation', 'Continue working toward the active goal']]);
    expect(contextOf(state, 3)).toEqual([]);
  });

  it('drops the model context of undone and cleared messages', () => {
    const state = fold([
      turnPrompt(0, 'p1'),
      userMessage('p1', 'first'),
      stepBegin(0, 1, 's1'),
      reminder('before the steer', 'plan_mode'),
      userMessage('p2', 'steer now', { kind: 'user', inTurn: true }),
      reminder('after the steer', 'plan_mode'),
      turnEnded(0, 'completed'),
      reminder('between turns', 'session_start'),
    ]);
    expect(state.pendingModelContext).toHaveLength(1);

    undoConversationTurns(state, 1);

    expect(shape(state.turns[0])).toEqual(['opener:first']);
    expect(contextOf(state, 0)).toEqual([[1, 'reminder', 'plan_mode', 'before the steer']]);
    expect(state.pendingModelContext).toEqual([]);

    applyConversationRecord(state, reminder('again', 'plan_mode'));
    applyConversationRecord(state, record('context.clear', {}));
    expect(state.modelContext).toEqual({});
    expect(state.pendingModelContext).toEqual([]);
  });

  it('keeps the latest system prompt and tool definitions apart from the turns', () => {
    const state = fold([
      record('profile.bind', { systemPrompt: 'You are helpful.', thinkingEffort: 'off', disallowedTools: [] }),
      record('llm.tools_snapshot', { hash: 'tools-1', tools }),
      turnPrompt(0, 'p1'),
      userMessage('p1', 'hello'),
      record('config.update', { modelAlias: 'other' }),
    ]);
    const unchanged = state.modelContextSnapshot;
    applyConversationRecord(state, record('config.update', { systemPrompt: 'You are helpful.' }));
    expect(state.modelContextSnapshot).toBe(unchanged);
    applyConversationRecord(state, record('config.update', { systemPrompt: 'You are terse.' }));
    applyConversationRecord(state, record('context.clear', {}));

    expect(state.modelContextSnapshot).toEqual({ system_prompt: 'You are terse.', tools });
    expect(state.turns).toEqual([]);
  });

  it('sends the hidden model context and the latest snapshot to debug subscribers only', async () => {
    const h = feedHarness([
      new ProfileBind({ agentId: 'main', systemPrompt: 'You are helpful.', thinkingEffort: 'off', disallowedTools: [] }).serialize(),
    ]);
    const debug: FeedEvent[] = [];
    h.feed.subscribeWithModelContext((event) => debug.push(event));
    await h.dispatcher.restore();
    await h.feed.ready;
    expect(h.feed.modelContextSnapshot()).toEqual({ system_prompt: 'You are helpful.' });

    await h.dispatcher.dispatch(prompt(0, 'p1'));
    await h.dispatcher.dispatch(userPrompt('p1', 'hello'));
    await h.dispatcher.dispatch(injection('plan mode'));
    await h.dispatcher.dispatch(new LlmToolsSnapshot({ agentId: 'main', hash: 'tools-1', tools }));
    await h.dispatcher.dispatch(new ConfigUpdate({ agentId: 'main', modelAlias: 'other' }));
    await flushed();

    expect(frameSummary(h.events)).toEqual(['turn.started', 'item.ended:p1']);
    expect(frameSummary(debug)).toEqual(['turn.started', 'item.ended:p1', 'item.ended:ctx_0', 'model_context.snapshot']);
    expect(debug.at(-1)).toEqual({ type: 'model_context.snapshot', system_prompt: 'You are helpful.', tools });
    expect((await h.feed.page(undefined, 20)).turns[0]?.items.map((item) => item.item_id)).toEqual(['p1']);
    expect((await h.feed.page(undefined, 20, { debugContext: true })).turns[0]?.items).toEqual([
      expect.objectContaining({ item_id: 'p1', type: 'user_message' }),
      expect.objectContaining({ item_id: 'ctx_0', type: 'model_context', source: 'reminder', name: 'plan_mode', text: 'plan mode' }),
    ]);
    h.dispatcher.dispose();
  });

  it('takes back from debug subscribers the model context an undo removes', async () => {
    const h = feedHarness([
      turnPrompt(0, 'start'), userMessage('start', 'First question'),
      stepBegin(0, 1, 'first'), contentPart(0, 1, 'first', { type: 'text', text: 'First reply' }),
      stepEnd(0, 1, 'first', { finishReason: 'tool_use' }),
      reminder('before the follow-up', 'plan_mode'),
      userMessage('followup', 'Follow-up question', { kind: 'user', inTurn: true }),
      reminder('after the follow-up', 'plan_mode'),
      turnEnded(0, 'completed'),
    ]);
    const debug: FeedEvent[] = [];
    h.feed.subscribeWithModelContext((event) => debug.push(event));
    await h.dispatcher.restore();
    await h.feed.ready;

    await h.dispatcher.dispatch(new ContextUndo({ agentId: 'main', count: 1 }));
    await flushed();

    expect(removals(h.events)).toEqual(['item.removed:followup']);
    expect(removals(debug)).toEqual(['item.removed:followup', 'item.removed:ctx_1']);
    expect((await h.feed.page(undefined, 20, { debugContext: true })).turns[0]?.items.map((item) => item.item_id)).toEqual([
      'start',
      'first:0',
      'ctx_0',
    ]);
    h.dispatcher.dispose();
  });
});

describe('hooks a turn ran', () => {
  const command = (text: string, matcher?: string): Record<string, unknown> => ({ source: 'command', command: text, matcher });
  const hookExecuted = (turnId: number | undefined, hookEvent: string, ...hooks: Record<string, unknown>[]): WireRecord =>
    record('hook.executed', { turnId, hookEvent, hooks });
  const ran = (turnId: number | undefined, hookEvent: string, ...hooks: HookExecuted['hooks'][number][]): HookExecuted =>
    new HookExecuted({ agentId: 'main', turnId, hookEvent, hooks });

  it('counts each hook per turn in the order it first ran, also after the turn ended, and leaves turns without hooks as they were', () => {
    const state = fold([
      turnPrompt(0, 'p0'), userMessage('p0', 'first'),
      hookExecuted(0, 'PreToolUse', command('lint.sh', '^Bash$'), { source: 'plugin', pluginId: 'acme', matcher: 'Bash' }),
      hookExecuted(0, 'PreToolUse', command('lint.sh', '^Bash$')),
      hookExecuted(undefined, 'PostToolUse', command('lint.sh', '^Bash$')),
      hookExecuted(0, 'PreToolUse', command('lint.sh')),
      turnEnded(0, 'completed'),
      hookExecuted(undefined, 'Notification', command('late.sh')),
      turnPrompt(1, 'p1'), userMessage('p1', 'second'),
      hookExecuted(0, 'Stop', command('notify.sh')),
      hookExecuted(7, 'Stop', command('lost.sh')),
      hookExecuted(1, 'Stop', { source: 'unknown', command: 'ignored.sh' }),
      turnEnded(1, 'completed'),
    ]);

    expect(state.turns.map((turn) => turn.hooks)).toEqual([
      [
        { event: 'PreToolUse', source: 'command', command: 'lint.sh', matcher: '^Bash$', count: 2 },
        { event: 'PreToolUse', source: 'plugin', plugin_id: 'acme', matcher: 'Bash', count: 1 },
        { event: 'PostToolUse', source: 'command', command: 'lint.sh', matcher: '^Bash$', count: 1 },
        { event: 'PreToolUse', source: 'command', command: 'lint.sh', count: 1 },
        { event: 'Stop', source: 'command', command: 'notify.sh', count: 1 },
      ],
      undefined,
    ]);
    expect(Object.keys(state.turns[1]!)).not.toContain('hooks');
    expect(JSON.parse(JSON.stringify(state.turns[0]!.hooks))).toEqual([
      { event: 'PreToolUse', source: 'command', command: 'lint.sh', matcher: '^Bash$', count: 2 },
      { event: 'PreToolUse', source: 'plugin', plugin_id: 'acme', matcher: 'Bash', count: 1 },
      { event: 'PostToolUse', source: 'command', command: 'lint.sh', matcher: '^Bash$', count: 1 },
      { event: 'PreToolUse', source: 'command', command: 'lint.sh', count: 1 },
      { event: 'Stop', source: 'command', command: 'notify.sh', count: 1 },
    ]);
  });

  it('gives a hook that ran before its turn was recorded to that turn, and forgets it when the turn never appears', () => {
    const state = fold([
      hookExecuted(0, 'UserPromptSubmit', command('gate.sh')),
      turnEnded(0, 'cancelled'),
      hookExecuted(0, 'UserPromptSubmit', command('gate.sh')),
      hookExecuted(0, 'TurnStarted', command('started.sh')),
      turnPrompt(0, 'p0'), userMessage('p0', 'first'),
      hookExecuted(0, 'UserPromptSubmit', command('gate.sh')),
      turnEnded(0, 'completed'),
      hookExecuted(1, 'UserPromptSubmit', command('gate.sh')),
      turnEnded(1, 'blocked', { promptIds: ['p1'], error: { code: 'prompt.blocked', message: 'no' } }),
    ]);

    expect(state.turns.map((turn) => [turn.turn_number, turn.end_reason, turn.hooks])).toEqual([
      [0, undefined, [
        { event: 'UserPromptSubmit', source: 'command', command: 'gate.sh', count: 2 },
        { event: 'TurnStarted', source: 'command', command: 'started.sh', count: 1 },
      ]],
      [1, 'blocked', [{ event: 'UserPromptSubmit', source: 'command', command: 'gate.sh', count: 1 }]],
    ]);
    expect(state.pendingHooks).toEqual({});
  });

  it('drops the hooks of undone and cleared turns', () => {
    const records = [
      turnPrompt(0, 'p0'), userMessage('p0', 'first'), hookExecuted(0, 'Stop', command('a.sh')), turnEnded(0, 'completed'),
      turnPrompt(1, 'p1'), userMessage('p1', 'second'), hookExecuted(1, 'Stop', command('b.sh')), turnEnded(1, 'completed'),
      hookExecuted(2, 'UserPromptSubmit', command('gate.sh')),
    ];
    const undone = fold([...records, record('context.undo', { count: 1 })]);
    expect(undone.turns.map((turn) => turn.hooks?.map((hook) => hook.command))).toEqual([['a.sh']]);
    expect(undone.pendingHooks).toEqual({});
    const cleared = fold([...records, record('context.clear', {})]);
    expect(cleared.turns).toEqual([]);
    expect(cleared.pendingHooks).toEqual({});
  });

  it('sends the hooks of a running and of an ended turn as turn updates, ends the turn once, and restores them from the log', async () => {
    const h = feedHarness([]);
    await runningTurn(h);
    await h.dispatcher.dispatch(ran(0, 'PreToolUse', { source: 'command', command: 'lint.sh', matcher: 'Bash' }));
    await flushed();
    await h.dispatcher.dispatch(ran(0, 'PreToolUse', { source: 'command', command: 'lint.sh', matcher: 'Bash' }));
    await flushed();
    const lint = { event: 'PreToolUse', source: 'command', command: 'lint.sh', matcher: 'Bash' };
    expect(h.events).toEqual([
      expect.objectContaining({ type: 'turn.updated', hooks: [{ ...lint, count: 1 }] }),
      expect.objectContaining({ type: 'turn.updated', hooks: [{ ...lint, count: 2 }] }),
    ]);
    expect(h.events.every((event) => event.type === 'turn.updated' && event.step === undefined && event.retry === undefined)).toBe(true);

    h.events.length = 0;
    await h.dispatcher.dispatch(new TurnEnded({ agentId: 'main', turnId: 0, reason: 'completed' }));
    await flushed();
    expect(h.events).toEqual([
      expect.objectContaining({ type: 'turn.ended', turn: expect.objectContaining({ status: 'ended', hooks: [{ ...lint, count: 2 }] }) }),
    ]);

    h.events.length = 0;
    await h.dispatcher.dispatch(ran(0, 'Stop', { source: 'plugin', pluginId: 'acme' }));
    await flushed();
    const hooks = [{ ...lint, count: 2 }, { event: 'Stop', source: 'plugin', plugin_id: 'acme', count: 1 }];
    expect(h.events).toEqual([expect.objectContaining({ type: 'turn.updated', hooks })]);
    expect((await h.feed.page(undefined, 20)).turns[0]).toMatchObject({ status: 'ended', hooks });

    h.events.length = 0;
    await h.dispatcher.restore();
    await flushed();
    expect(h.events).toEqual([]);
    expect((await h.feed.page(undefined, 20)).turns[0]).toMatchObject({ status: 'ended', hooks });
    h.dispatcher.dispose();
  });

  it('carries the hooks a turn already ran on the frame that announces it', async () => {
    const h = feedHarness([]);
    await h.dispatcher.restore();
    await h.feed.ready;
    await h.dispatcher.dispatch(ran(0, 'UserPromptSubmit', { source: 'command', command: 'gate.sh' }));
    await flushed();
    expect(h.events).toEqual([]);
    await h.dispatcher.dispatch(prompt(0, 'p1'));
    await h.dispatcher.dispatch(userPrompt('p1', 'run it'));
    await flushed();
    expect(h.events.filter((event) => event.type === 'turn.started' || event.type === 'turn.updated')).toEqual([
      expect.objectContaining({ type: 'turn.started', turn: expect.objectContaining({ hooks: [{ event: 'UserPromptSubmit', source: 'command', command: 'gate.sh', count: 1 }] }) }),
    ]);
    h.dispatcher.dispose();
  });
});
