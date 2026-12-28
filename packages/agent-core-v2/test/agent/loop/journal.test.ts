import { describe, expect, it, vi } from 'vitest';
import { TestInstantiationService } from '#/_base/di/test';

import { AgentLoopEvent } from '#/agent/loop/agentLoopEvent';
import { LoopJournal } from '#/agent/loop/journal';
import { restore1x } from '../../wire/v1x/restore';
import { dehydrateLoopJournalRecord } from '#/wire/dehydrate';
import {
  createLoop,
  createMaxStepsExceededError,
  createProviderFilteredError,
  type LoopEmitted,
} from '@moonshot-ai/core/loop/index';
import { successfulExecutor } from './core/executor';
import { usableOutputOf } from '@moonshot-ai/core/llm/policy/settle';
import { contextFromHistoryEntry } from '#/wire/v1x/messageCodec';
import { AgentLoopRequestObserver, type ResolvedRequestContext } from '#/agent/loop/requestObservation';
import { SessionRequestAttributionService } from '#/session/requestAttribution/requestAttributionService';
import { AgentStateService } from '#/agent/state/agentStateService';
import { ContextAppendLoopEvent } from '#/agent/contextMemory/contextEvents';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ILogService } from '#/_base/log/log';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { createAssistantMessage, createUserMessage, type ToolCall, type UserMessage } from '@moonshot-ai/core/llm/message';
import type { ThinkingEffort } from '@moonshot-ai/core/llm/request';
import type { LoopRecordedEvent } from '#/agent/contextMemory/loopEventFold';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { TurnCancel, TurnEnded } from '#/agent/loop/turnOps';
import { PromptCompleted } from '#/agent/prompt/promptEvents';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { AgentEventBusView, EventBusService } from '#/app/event/eventBusService';
import type { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';
import type { IWireService } from '#/wire/wire';
import type { WireRecord } from '#/wire/record';
import { normalizeLegacyTurnSteerRecords } from '#/wire/human';
import { computeForkLine, parseTree, restorableChain } from '#/wire/tree/index';
import { fromPersistentWireRecord, toPersistentWireRecord } from '#/wire/wireService';
import { recordingWireLog, registerTestAgentWire, registerTestEventDispatcher, stubAgentWire } from '../../wire/stubs';

function prompt(id: string, text = id): UserMessage {
  return createUserMessage(text, { source: 'input', promptId: id });
}

function assistant(text: string, toolCalls: ToolCall[] = []) {
  return createAssistantMessage([{ type: 'text' as const, text }], toolCalls, { source: 'llm' });
}

function memoryWire(records: WireRecord[]): IWireService {
  return {
    ...stubAgentWire(),
    append: (record) => {
      records.push(record);
    },
    readHumanChain: () => records.map((record, index) => ({ record, line: index + 1 })),
    readLoopChain: () => records.map((record, index) => ({ record, line: index + 1 })),
  };
}

describe('loop journal restore', () => {
  it('restores public history and turn clock while ignoring agent records', () => {
    const snapshot = restore1x([
      { type: 'agent.message.appended', message: prompt('ignored') },
      { type: 'profile.bind', agentId: 'main', thinkingEffort: 'off', systemPrompt: 'from-bind', disallowedTools: [] },
      { type: 'config.update', agentId: 'main', systemPrompt: 'from-update' },
      { type: 'context.append_message', message: contextFromHistoryEntry(prompt('old')) },
      { type: 'turn.prompt', input: [], trigger: 'normal', origin: { kind: 'user' }, turnId: 0 },
      { type: 'turn.cancel', turnId: 2, target: 'queued' },
      { type: 'turn.prompt', input: [], trigger: 'normal', origin: { kind: 'user' } },
      { type: 'agent.turn.started', turnId: 99, trigger: 'normal' },
    ]);

    expect(snapshot.input.messages!).toMatchObject([{ role: 'user', content: prompt('old').content }]);
    expect(snapshot.input.nextTurnId).toBe(3);
    const promptBeforeMessage = restore1x([
      { type: 'turn.prompt', input: [], trigger: 'normal', origin: { kind: 'user' }, promptId: 'old', turnId: 0 },
      { type: 'context.append_message', message: contextFromHistoryEntry(prompt('old')) },
      { type: 'turn.ended', turnId: 0, reason: 'completed' },
    ]);
    expect(promptBeforeMessage.input.messages!).toMatchObject([{ role: 'user', content: prompt('old').content }]);
    expect(promptBeforeMessage.input.nextTurnId).toBe(1);
    expect(snapshot.input.profile?.systemPrompt).toBe('from-update');
    expect(snapshot.input.unfinished).toBeUndefined();
  });

  it('settles interrupted public step and tool records without inventing an unfinished resume', () => {
    const snapshot = restore1x([
      { type: 'context.append_message', message: contextFromHistoryEntry(prompt('first')) },
      { type: 'turn.prompt', input: [], trigger: 'normal', origin: { kind: 'user' }, turnId: 2 },
      { type: 'context.append_loop_event', event: { type: 'step.begin', uuid: 'step', turnId: '2', step: 1 } },
      { type: 'context.append_loop_event', event: { type: 'content.part', stepUuid: 'step', turnId: '2', step: 1, part: { type: 'text', text: 'working' } } },
      { type: 'context.append_loop_event', event: { type: 'tool.call', stepUuid: 'step', turnId: '2', step: 1, toolCallId: 'bg', name: 'Bash', args: {} } },
      { type: 'agent.tool.async_ended', toolCallId: 'bg', entry: prompt('ignored') },
    ]);

    expect(snapshot.input.messages!.map((entry) => entry.role)).toEqual(['user', 'assistant', 'tool']);
    expect(snapshot.input.messages![1]?.attributes?.partial).toBeUndefined();
    expect(snapshot.input.messages![2]).toMatchObject({
      role: 'tool',
      toolCallId: 'bg',
      attributes: { isError: true },
    });
    expect(snapshot.input.nextTurnId).toBe(3);
    expect(snapshot.input.unfinished).toBeUndefined();
    const loop = createLoop({ input: snapshot.input, executor: successfulExecutor(['Bash'], '') });
    expect(loop.state.status).toBe('idle');
    expect(loop.state.nextTurnId).toBe(3);
    const partial = usableOutputOf({
      role: 'assistant',
      content: [
        { type: 'think', think: 'before' },
        { type: 'think', think: 'signed', encrypted: 'sig' },
        { type: 'think', think: 'after' },
        { type: 'text', text: 'answer' },
        { type: 'text', text: ' ' },
      ],
      toolCalls: [],
    });
    expect(partial?.content).toEqual([
      { type: 'think', think: 'before' },
      { type: 'think', think: 'signed', encrypted: 'sig' },
      { type: 'text', text: 'answer' },
    ]);
    expect(usableOutputOf({
      role: 'assistant',
      content: [{ type: 'think', think: 'unsigned' }, { type: 'text', text: ' ' }],
      toolCalls: [],
    })).toBeNull();
  });

  it('writes one prompt per turn and converts legacy steers on read', () => {
    const records: WireRecord[] = [];
    const journal = new LoopJournal(memoryWire(records), 'main');
    const prior = prompt('prior');
    const first = prompt('p1');
    const second = prompt('p2');
    journal.append({ type: 'message.appended', turnId: 0, step: 0, source: 'remind', message: prior });
    expect(records).toMatchObject([{ type: 'context.append_message' }]);
    journal.append({ type: 'prompt.submitted', message: prompt('active') });
    journal.append({ type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' });
    journal.append({ type: 'message.appended', turnId: 0, step: 0, source: 'normal', message: prompt('active') });
    journal.append({ type: 'prompt.submitted', message: first });
    journal.append({ type: 'prompt.submitted', message: second });
    journal.append({ type: 'prompt.steered', promptIds: ['p1', 'p2'], messages: [first, second] });
    journal.append({ type: 'turn.ended', turnId: 0, outcome: { type: 'done' }, continuation: 'turn' });
    journal.append({ type: 'turn.started', promptIds: [], turnId: 1, trigger: 'notify', promptOnly: true });
    journal.append({ type: 'message.appended', turnId: 1, step: 0, source: 'notify', message: first });
    journal.append({ type: 'turn.ended', turnId: 1, outcome: { type: 'done' }, continuation: 'turn' });
    journal.append({ type: 'turn.started', promptIds: [], turnId: 2, trigger: 'notify' });
    journal.append({ type: 'message.appended', turnId: 2, step: 0, source: 'notify', message: second });
    journal.append({ type: 'turn.ended', turnId: 2, outcome: { type: 'done' }, continuation: 'none' });

    expect(records.at(-1)).toMatchObject({ type: 'turn.ended', turnId: 2, continuation: 'none' });
    expect(records.filter((record) => record.type === 'turn.steer')).toHaveLength(0);
    expect(records.filter((record) => record.type === 'turn.prompt')).toMatchObject([
      { turnId: 0, promptId: 'active' },
      { turnId: 1, promptId: 'p1', trigger: 'notify' },
      { turnId: 2, promptId: 'p2', trigger: 'notify' },
    ]);
    expect(records.every((record) => !record.type.startsWith('agent.'))).toBe(true);
    expect(restore1x(records).input.messages!.map((entry) => entry.role)).toEqual(['user', 'user', 'user', 'user']);
    expect(restore1x(records).input.messages![0]).toMatchObject({ role: 'user', content: prior.content });

    const historical = normalizeLegacyTurnSteerRecords([
      { type: 'turn.prompt', turnId: 0, input: [], origin: { kind: 'user' } },
      { type: 'turn.steer', turnId: 0, input: [{ type: 'text', text: 'first' }], origin: { kind: 'user' }, messageId: 'p1' },
      { type: 'context.append_loop_event', event: { type: 'step.begin', turnId: '0', step: 2 } },
      { type: 'turn.steer', turnId: 0, input: [{ type: 'text', text: 'second' }], origin: { kind: 'user' }, messageId: 'p2' },
      { type: 'turn.ended', turnId: 0, reason: 'completed' },
    ]);
    expect(historical.map((record) => record.type)).toEqual([
      'turn.prompt',
      'turn.ended',
      'turn.prompt',
      'context.append_loop_event',
      'turn.ended',
      'turn.prompt',
      'turn.ended',
    ]);
    expect(historical.filter((record) => record.type === 'turn.prompt')).toMatchObject([
      { turnId: 0 },
      { turnId: 1, promptId: 'p1', trigger: 'notify' },
      { turnId: 2, promptId: 'p2', trigger: 'notify' },
    ]);
    expect(historical[3]).toMatchObject({ event: { turnId: '1', step: 1 } });
    expect(historical.at(-1)).toMatchObject({ turnId: 2 });
  });

  it('writes neither the prompt nor its content for a turn blocked at turn start', () => {
    const records: WireRecord[] = [];
    const journal = new LoopJournal(memoryWire(records), 'main');
    const cause = { by: 'prompt', reason: 'blocked', message: 'no secrets' };
    journal.append({ type: 'prompt.submitted', message: prompt('p_block', 'secret text') });
    journal.append({ type: 'turn.started', promptIds: ['p_block'], turnId: 0, trigger: 'normal' });
    journal.append({
      type: 'turn.ended',
      turnId: 0,
      outcome: { type: 'blocked', at: 'turn.starting', cause },
      continuation: 'none',
    });

    expect(records.filter((record) => record.type === 'turn.prompt' || record.type === 'context.append_message')).toEqual([]);
    expect(JSON.stringify(records)).not.toContain('secret text');
    expect(restore1x(records).input.messages).toEqual([]);
  });

  it('writes no records in standalone mode for an unrecorded turn aborted during turn start', () => {
    const records: WireRecord[] = [];
    const journal = new LoopJournal(memoryWire(records), 'main');
    journal.append({ type: 'prompt.submitted', message: prompt('p_abort', 'canceled text') });
    journal.append({ type: 'turn.started', promptIds: ['p_abort'], turnId: 0, trigger: 'normal' });
    journal.append({
      type: 'turn.ended',
      turnId: 0,
      outcome: { type: 'aborted', reason: 'user_cancelled' },
      continuation: 'none',
    });

    expect(records).toEqual([]);
  });

  it('omits TurnEnded.promptIds for a start-blocked notify head and reports only the normal head when mixed', () => {
    const records: WireRecord[] = [];
    const journal = new LoopJournal(memoryWire(records), 'main');
    const cause = { by: 'prompt', reason: 'blocked', message: 'denied' } as const;
    journal.append({ type: 'prompt.notified', message: prompt('n_block') });
    journal.append({ type: 'turn.started', promptIds: ['n_block'], turnId: 0, trigger: 'notify' });
    journal.append({
      type: 'turn.ended',
      turnId: 0,
      outcome: { type: 'blocked', at: 'turn.starting', cause },
      continuation: 'none',
    });
    journal.append({ type: 'turn.started', promptIds: ['p_head', 'n_piggyback'], turnId: 1, trigger: 'normal' });
    journal.append({
      type: 'turn.ended',
      turnId: 1,
      outcome: { type: 'blocked', at: 'turn.starting', cause },
      continuation: 'none',
    });

    const ended = records.filter((record) => record.type === 'turn.ended');
    expect(ended).toHaveLength(2);
    expect(ended[0]).toMatchObject({ turnId: 0, reason: 'blocked' });
    expect(ended[0]).not.toHaveProperty('promptIds');
    expect(ended[1]).toMatchObject({ turnId: 1, reason: 'blocked', promptIds: ['p_head'] });
  });

  it('persists a single step.begin/end pair with the step.started id across retries', () => {
    const records: WireRecord[] = [];
    const journal = new LoopJournal(memoryWire(records), 'main');
    journal.append({ type: 'turn.started', promptIds: ['p1'], turnId: 0, trigger: 'normal' });
    journal.append({ type: 'message.appended', turnId: 0, source: 'normal', message: prompt('p1') });
    journal.append({ type: 'step.started', turnId: 0, step: 1, stepId: 'logical-step-1' });
    journal.append({ type: 'llm.started', turnId: 0, step: 1, provider: 'test', model: 'm', messageCount: 1 });
    expect(records.at(-1)).toMatchObject({
      type: 'context.append_loop_event',
      event: { type: 'step.begin', uuid: 'logical-step-1', turnId: '0', step: 1 },
    });
    journal.append({
      type: 'llm.requested',
      turnId: 0,
      step: 1,
      provider: 'test',
      model: 'm',
      systemPromptHash: 'h',
      toolsHash: 't',
      messageCount: 1,
      attempt: 1,
    });
    journal.append({
      type: 'llm.retry',
      turnId: 0,
      step: 1,
      reason: 'backoff',
      failedAttempt: 1,
      nextAttempt: 2,
      maxAttempts: 3,
      delayMs: 1,
      error: {
        kind: 'rate_limit',
        message: 'slow down',
        statusCode: 429,
        requestId: null,
        retryAfterMs: 1,
        headers: null,
        retryable: true,
      },
    });
    journal.append({
      type: 'llm.requested',
      turnId: 0,
      step: 1,
      provider: 'test',
      model: 'm',
      systemPromptHash: 'h',
      toolsHash: 't',
      messageCount: 1,
      attempt: 2,
    });
    journal.append({ type: 'message.appended', turnId: 0, step: 1, source: 'llm', message: assistant('recovered') });
    journal.append({ type: 'step.ended', turnId: 0, step: 1, outcome: { type: 'done' } });

    const loopEvents = records
      .filter((record) => record.type === 'context.append_loop_event')
      .map((record) => record['event'] as LoopRecordedEvent);
    const begins = loopEvents.filter((event) => event.type === 'step.begin');
    const ends = loopEvents.filter((event) => event.type === 'step.end');
    const parts = loopEvents.filter((event) => event.type === 'content.part');

    expect(begins).toMatchObject([{ uuid: 'logical-step-1', turnId: '0', step: 1 }]);
    expect(ends).toMatchObject([{ uuid: 'logical-step-1', finishReason: 'end_turn' }]);
    expect(parts).toMatchObject([{ stepUuid: 'logical-step-1' }]);
  });

  it('writes step-setup reminders before step.begin so wire 1.5 readers keep reminder order', () => {
    const records: WireRecord[] = [];
    const journal = new LoopJournal(memoryWire(records), 'main');
    journal.append({ type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' });
    journal.append({ type: 'message.appended', turnId: 0, step: 0, source: 'normal', message: prompt('p1') });
    journal.append({ type: 'step.started', turnId: 0, step: 1, stepId: 'logical-step-1' });
    journal.append({
      type: 'message.appended',
      turnId: 0,
      step: 1,
      source: 'remind',
      message: createUserMessage('<setup-reminder>'),
    });
    expect(records.at(-1)).toMatchObject({
      type: 'context.append_message',
      message: { role: 'user', content: [{ type: 'text', text: '<setup-reminder>' }] },
    });
    journal.append({ type: 'llm.started', turnId: 0, step: 1, provider: 'test', model: 'm', messageCount: 2 });
    expect(records.at(-1)).toMatchObject({
      type: 'context.append_loop_event',
      event: { type: 'step.begin', uuid: 'logical-step-1', turnId: '0', step: 1 },
    });
    journal.append({ type: 'message.appended', turnId: 0, step: 1, source: 'llm', message: assistant('answer') });
    journal.append({ type: 'step.ended', turnId: 0, step: 1, outcome: { type: 'done' } });
    journal.append({ type: 'turn.ended', turnId: 0, outcome: { type: 'done' }, continuation: 'none' });

    const summary = records.map((record) => {
      if (record.type === 'context.append_message') {
        return `message:${(record['message'] as { content: Array<{ text: string }> }).content[0]!.text}`;
      }
      if (record.type === 'context.append_loop_event') {
        return `loop:${(record['event'] as LoopRecordedEvent).type}`;
      }
      return record.type;
    });
    expect(summary).toEqual([
      'turn.prompt',
      'message:p1',
      'message:<setup-reminder>',
      'loop:step.begin',
      'loop:content.part',
      'loop:step.end',
      'turn.ended',
    ]);
  });

  it('closes a step that never reached llm.started with a paired step.begin/end after reminders', () => {
    const records: WireRecord[] = [];
    const journal = new LoopJournal(memoryWire(records), 'main');
    journal.append({ type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' });
    journal.append({ type: 'message.appended', turnId: 0, step: 0, source: 'normal', message: prompt('p1') });
    journal.append({ type: 'step.started', turnId: 0, step: 1, stepId: 'blocked-step' });
    journal.append({
      type: 'message.appended',
      turnId: 0,
      step: 1,
      source: 'remind',
      message: createUserMessage('<setup-reminder>'),
    });
    journal.append({
      type: 'step.ended',
      turnId: 0,
      step: 1,
      outcome: {
        type: 'blocked',
        at: 'step.starting',
        cause: { by: 'step', reason: 'step_hook_failed', message: 'blocked by hook' },
      },
    });

    const reminderIndex = records.findIndex(
      (record) => record.type === 'context.append_message' && JSON.stringify(record['message']).includes('<setup-reminder>'),
    );
    const loopEvents = records
      .filter((record) => record.type === 'context.append_loop_event')
      .map((record) => record['event'] as LoopRecordedEvent);
    expect(reminderIndex).toBeGreaterThan(-1);
    expect(reminderIndex).toBeLessThan(records.findIndex((record) => record.type === 'context.append_loop_event'));
    expect(loopEvents).toMatchObject([
      { type: 'step.begin', uuid: 'blocked-step' },
      { type: 'step.end', uuid: 'blocked-step' },
    ]);
  });

  it('restores legacy wire logs that contain empty per-attempt step.end(error) pairs', () => {
    const snapshot = restore1x([
      { type: 'turn.prompt', input: [], trigger: 'normal', origin: { kind: 'user' }, turnId: 0 },
      { type: 'context.append_message', message: contextFromHistoryEntry(prompt('retry legacy')) },
      { type: 'context.append_loop_event', event: { type: 'step.begin', uuid: 'attempt-1', turnId: '0', step: 1 } },
      { type: 'context.append_loop_event', event: { type: 'step.end', uuid: 'attempt-1', turnId: '0', step: 1, finishReason: 'error' } },
      { type: 'context.append_loop_event', event: { type: 'step.begin', uuid: 'attempt-2', turnId: '0', step: 1 } },
      { type: 'context.append_loop_event', event: { type: 'content.part', uuid: 'c1', stepUuid: 'attempt-2', turnId: '0', step: 1, block: 0, part: { type: 'text', text: 'recovered' } } },
      { type: 'context.append_loop_event', event: { type: 'step.end', uuid: 'attempt-2', turnId: '0', step: 1, finishReason: 'end_turn' } },
      { type: 'turn.ended', turnId: 0, reason: 'completed' },
    ]);

    expect(snapshot.input.messages!.map((entry) => entry.role)).toEqual(['user', 'assistant']);
    expect(snapshot.input.messages![1]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'recovered' }],
    });
  });

  it('round-trips public message media and rich metadata through persistent Wire encoding', () => {
    const entry: UserMessage = {
      role: 'user',
      content: [
        { type: 'text', text: 'image', contentType: 'text/markdown', meta: { kind: 'skill' } },
        { type: 'image_url', imageUrl: { url: 'kimi-file://image', id: 'image', name: 'image.png' } },
      ],
      attributes: { source: 'input', toolCallId: 'call-1' },
    };
    const record: WireRecord = {
      type: 'context.append_message',
      message: contextFromHistoryEntry(entry),
    };

    const persistent = toPersistentWireRecord(record);
    const restored = fromPersistentWireRecord(persistent);
    expect(restored).toEqual(record);

    const dehydrated = dehydrateLoopJournalRecord(record, () => [{ type: 'text', text: 'offloaded' }]);
    expect(dehydrated).toMatchObject({
      message: { content: [{ type: 'text', text: 'offloaded' }] },
    });
  });

  it('writes public records into the real Wire active chain and restores them after persistence', async () => {
    const persisted: WireRecord[] = [];
    const ix = new TestInstantiationService();
    try {
      const wire = registerTestAgentWire(ix, 'wire/loop-journal', { log: recordingWireLog(persisted), agentId: 'main' });
      await wire.open();
      const dispatcher = registerTestEventDispatcher(ix);
      const journal = new LoopJournal(wire, 'main', dispatcher);
      const entry: UserMessage = {
        role: 'user',
        content: [
          { type: 'text', text: 'media', contentType: 'text/markdown' },
          { type: 'image_url', imageUrl: { url: 'kimi-file://image', id: 'image' } },
        ],
        attributes: { source: 'input', promptId: 'media' },
      };
      const passthroughKey = 'https://relay.example.com/v1#gemini-3-pro';
      const answer = {
        ...assistant('answer', [
          {
            type: 'function',
            id: 'local_call',
            rawId: 'call_native',
            name: 'get_weather',
            arguments: '{}',
            extras: { thought_signature_b64: 'sig-tool' },
            passthrough: { [passthroughKey]: { extra_content: { google: { thought_signature: 'sig-tool' } } } },
          },
        ]),
        content: [{
          type: 'text' as const,
          text: '',
          passthrough: { [passthroughKey]: { extra_content: { google: { thought_signature: 'sig-part' } } } },
        }],
      };
      journal.append({ type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' });
      journal.append({ type: 'message.appended', turnId: 0, step: 0, source: 'normal', message: entry });
      journal.append({ type: 'step.started', turnId: 0, step: 1, stepId: 'step-1' });
      journal.append({
        type: 'llm.ended',
        turnId: 0,
        step: 1,
        outcome: {
          type: 'done',
          usage: answer.attributes!.usage!,
          timing: {
            firstTokenLatencyMs: 100,
            streamDurationMs: 200,
            requestBuildMs: 30,
            serverFirstTokenMs: 70,
            serverDecodeMs: 150,
            clientConsumeMs: 50,
            clientBlockedMs: 20,
          },
        },
      });
      journal.append({ type: 'message.appended', turnId: 0, step: 1, source: 'llm', message: answer });
      journal.append({
        type: 'tool.started',
        turnId: 0,
        step: 1,
        toolCall: answer.toolCalls[0]!,
      });
      journal.append({
        type: 'step.ended',
        turnId: 0,
        step: 1,
        outcome: { type: 'done' },
      });
      await journal.settled();

      expect(persisted).toContainEqual({
        type: 'context.append_loop_event',
        agentId: 'main',
        time: expect.any(Number),
        event: expect.objectContaining({
          type: 'tool.call',
          toolCallId: 'local_call',
          rawId: 'call_native',
          extras: { thought_signature_b64: 'sig-tool' },
          passthrough: { [passthroughKey]: { extra_content: { google: { thought_signature: 'sig-tool' } } } },
        }),
      });
      expect(persisted.some((record) => record.type === 'context.append_message')).toBe(true);
      expect(persisted.every((record) => !record.type.startsWith('agent.'))).toBe(true);
      expect(JSON.stringify(persisted)).toContain('text/markdown');
      expect(persisted).toContainEqual(expect.objectContaining({
        type: 'context.append_loop_event',
        event: expect.objectContaining({
          type: 'step.end',
          llmFirstTokenLatencyMs: 100,
          llmStreamDurationMs: 200,
          llmRequestBuildMs: 30,
          llmServerFirstTokenMs: 70,
          llmServerDecodeMs: 150,
          llmClientConsumeMs: 50,
          llmClientBlockedMs: 20,
        }),
      }));
      const restored = restore1x(persisted).input.messages!;
      expect(restored.slice(0, 2)).toMatchObject([
        { role: 'user', content: entry.content },
        { role: 'assistant', content: answer.content, toolCalls: answer.toolCalls },
      ]);
      expect(restored[0]?.content[0]).not.toHaveProperty('meta');
      expect(restored.every((item) => item.attributes?.llmTiming === undefined)).toBe(true);
    } finally {
      ix.dispose();
    }
  });

  it('cuts undo and fork at public turn boundaries and ignores queued agent records', () => {
    const records: WireRecord[] = [
      { type: 'turn.prompt', turnId: 0, input: [], trigger: 'normal', origin: { kind: 'user' } },
      { type: 'context.append_message', message: contextFromHistoryEntry(prompt('first')) },
      { type: 'turn.ended', turnId: 0, reason: 'completed' },
      { type: 'turn.prompt', turnId: 1, input: [], trigger: 'normal', origin: { kind: 'user' } },
      { type: 'agent.input.submitted', entry: prompt('after-undo') },
    ];
    const entries = records.map((record, index) => ({ record, line: index + 1 }));
    const forkLine = computeForkLine(entries, new Set(), 1);
    expect(forkLine).toBe(3);
    const switched: WireRecord = {
      type: 'agent.switched',
      branch: 'b1',
      reason: 'undo',
      base: { branch: 'main', line: forkLine },
    };
    const tree = parseTree([...entries, { record: switched, line: 6 }], 6);
    const active = restorableChain([...entries, { record: switched, line: 6 }], tree);
    const restored = restore1x(active.map(({ record }) => record));

    expect(restored.input.messages!).toMatchObject([{ role: 'user', content: prompt('first').content }]);
    expect(restored.input.nextTurnId).toBe(2);
    expect(restored.input.unfinished).toBeUndefined();

    const mixed = [
      { type: 'context.append_message', message: contextFromHistoryEntry(prompt('first')) },
      { type: 'context.append_message', message: contextFromHistoryEntry(prompt('second')) },
      { type: 'agent.turn.started', turnId: 2, trigger: 'normal' },
    ].map((record, index) => ({ record, line: index + 1 }));
    expect(() => computeForkLine(mixed, new Set(), 2)).toThrow('insufficient');
  });

  it('restores multi-step tool exchanges and mid-step compaction without mutating input records', () => {
    const records: WireRecord[] = [
      { type: 'turn.prompt', turnId: 0, input: [], trigger: 'normal', origin: { kind: 'user' } },
      { type: 'context.append_message', message: contextFromHistoryEntry(prompt('run checks')) },
      {
        type: 'context.append_loop_event',
        event: { type: 'step.begin', uuid: 's1', turnId: '0', step: 1 },
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'content.part',
          stepUuid: 's1',
          turnId: '0',
          step: 1,
          block: 0,
          part: { type: 'text', text: 'checking' },
        },
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'tool.call',
          stepUuid: 's1',
          turnId: '0',
          step: 1,
          toolCallId: 'call_1',
          name: 'Read',
          args: { path: 'a.ts' },
        },
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'tool.result',
          toolCallId: 'call_1',
          result: { output: 'file-a', durationMs: 4 },
        },
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'step.end', uuid: 's1', turnId: '0', step: 1, finishReason: 'tool_calls' },
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'step.begin', uuid: 's2', turnId: '0', step: 2 },
      },
      {
        type: 'context.apply_compaction',
        summary: 'compacted summary',
        compactedCount: 3,
        keptUserMessageCount: 0,
        tokensBefore: 1000,
        tokensAfter: 200,
      },
      {
        type: 'context.append_loop_event',
        event: {
          type: 'content.part',
          stepUuid: 's2',
          turnId: '0',
          step: 2,
          block: 0,
          part: { type: 'text', text: 'done after compaction' },
        },
      },
      {
        type: 'context.append_loop_event',
        event: { type: 'step.end', uuid: 's2', turnId: '0', step: 2, finishReason: 'stop' },
      },
      { type: 'turn.ended', turnId: 0, reason: 'completed' },
    ];
    const beforeSnapshot = JSON.stringify(records);

    const restored = restore1x(records);

    expect(JSON.stringify(records)).toBe(beforeSnapshot);
    expect(restored.input.nextTurnId).toBe(1);
    expect(restored.input.messages!).toMatchObject([
      { role: 'user', content: [{ type: 'text', text: 'run checks' }] },
      { role: 'user', content: [{ type: 'text', text: 'compacted summary' }] },
      { role: 'user' },
      { role: 'assistant', content: [{ type: 'text', text: 'done after compaction' }] },
    ]);
    expect(Object.isFrozen(restored.input.messages![0]!.content)).toBe(true);
    expect(Object.isFrozen(restored.input.messages![3]!.content)).toBe(true);
  });

  it('restores settled baseline tools verbatim and deduplicates settled writes', () => {
    const baselineTools = [
      {
        name: 'Read',
        description: 'Persisted Read schema',
        parameters: { type: 'object', properties: { path: { type: 'string' } } },
      },
      {
        name: 'mcp__srv__echo',
        description: 'Persisted deferred echo schema',
        parameters: { type: 'object', properties: {} },
        deferred: true as const,
      },
    ];
    const restored = restore1x([
      { type: 'profile.bind', agentId: 'main', systemPrompt: 'sp', disallowedTools: [] },
      { type: 'tools.settled', agentId: 'main', tools: baselineTools },
      { type: 'context.append_message', message: contextFromHistoryEntry(prompt('hello')) },
    ]);
    expect(restored.input.profile?.tools).toEqual(baselineTools);

    const legacy = restore1x([
      {
        type: 'tool_select.initialized',
        agentId: 'main',
        tools: [
          { name: 'Read', description: 'Legacy Read', parameters: { type: 'object' }, source: 'builtin', origin: 'initial' },
          {
            name: 'mcp__srv__echo',
            description: 'Legacy echo',
            parameters: { type: 'object' },
            source: 'mcp',
            disclosure: 'deferred',
            origin: 'initial',
          },
        ],
      },
    ]);
    expect(legacy.input.profile?.tools).toBeUndefined();
    expect(restore1x([]).input.profile?.tools).toBeUndefined();

    const records: WireRecord[] = [];
    const journal = new LoopJournal(memoryWire(records), 'main');
    journal.settleTools(baselineTools);
    journal.append({ type: 'tools.settled', tools: [...baselineTools] });
    journal.append({ type: 'tools.settled', tools: [...baselineTools] });
    expect(records.filter((record) => record.type === 'tools.settled')).toHaveLength(1);
    expect(restore1x(records).input.profile?.tools).toEqual(baselineTools);

    journal.settleTools([baselineTools[0]!]);
    expect(records.filter((record) => record.type === 'tools.settled')).toHaveLength(2);
    expect(restore1x(records).input.profile?.tools).toEqual([baselineTools[0]!]);
  });
});

describe('loop journal terminal records', () => {
  it('keeps filtered step.end finishReason and writes coded turn.ended errors without a dispatcher', () => {
    const records: WireRecord[] = [];
    const journal = new LoopJournal(memoryWire(records), 'main');
    const filteredAssistant = createAssistantMessage([{ type: 'text', text: 'partial' }], [], {
      source: 'llm',
      finish: { finishReason: 'filtered', rawFinishReason: 'content_filter' },
    });

    journal.append({ type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' });
    journal.append({ type: 'step.started', turnId: 0, step: 1, stepId: 'step-filtered' });
    journal.append({ type: 'message.appended', turnId: 0, step: 1, source: 'llm', message: filteredAssistant });
    journal.append({ type: 'step.ended', turnId: 0, step: 1, outcome: { type: 'done' } });
    journal.append({
      type: 'turn.ended',
      turnId: 0,
      outcome: { type: 'failed', error: createProviderFilteredError() },
      continuation: 'none',
    });
    journal.append({ type: 'turn.started', promptIds: [], turnId: 1, trigger: 'normal' });
    journal.append({
      type: 'turn.ended',
      turnId: 1,
      outcome: { type: 'failed', error: createMaxStepsExceededError(2) },
      continuation: 'none',
    });
    journal.append({ type: 'turn.started', promptIds: [], turnId: 2, trigger: 'normal' });
    journal.append({
      type: 'turn.ended',
      turnId: 2,
      outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'prompt', reason: 'blocked' } },
      continuation: 'none',
    });

    expect(records.filter((record) => record.type === 'context.append_loop_event' && (record['event'] as LoopRecordedEvent).type === 'step.end')).toMatchObject([
      { event: { type: 'step.end', finishReason: 'filtered', providerFinishReason: 'filtered' } },
    ]);
    expect(records.filter((record) => record.type === 'turn.ended')).toMatchObject([
      {
        turnId: 0,
        reason: 'failed',
        error: {
          code: 'provider.filtered',
          name: 'ProviderFilteredError',
          message: 'Provider safety policy blocked the response.',
          details: { finishReason: 'filtered' },
          retryable: false,
        },
      },
      {
        turnId: 1,
        reason: 'failed',
        error: {
          code: 'loop.max_steps_exceeded',
          name: 'LoopError',
          message: 'Turn exceeded maxSteps=2. Raise loop_control.max_steps_per_turn in config.toml (takes effect without /reload for subsequent turns) or run "/update-config" to update it.',
          details: { maxSteps: 2 },
          retryable: false,
        },
      },
      { turnId: 2, reason: 'blocked', error: { code: 'prompt.blocked' }, promptIds: [] },
    ]);
    expect(records.filter((record) => record.type === 'turn.prompt').map((record) => record['turnId'])).not.toContain(2);
  });

  it('writes resolved thinking effort into step.end and keeps it through wire serialization and event schema parsing', () => {
    const records: WireRecord[] = [];
    const attribution = new SessionRequestAttributionService();
    const observer = new AgentLoopRequestObserver(
      {} as ILogService,
      {} as ITelemetryService,
      {} as IEventDispatcher,
      {} as ISessionUsageService,
      { agentId: 'main' } as IAgentScopeContext,
      new AgentStateService(),
      attribution,
    );
    const context = (thinkingEffort: ThinkingEffort, step: number): ResolvedRequestContext => ({
      model: {
        id: 'example-model',
        protocol: 'openai',
        spec: { provider: 'openai', name: 'example-model' },
        endpoint: { baseUrl: 'https://api.example.com/v1' },
      },
      modelAlias: 'example',
      thinkingEffort,
      systemPrompt: '',
      messages: [],
      contextRevision: 0,
      promptCacheProbe: undefined,
      source: { type: 'turn', turnId: 0, step },
      logFields: {},
      runtime: { historyRevision: () => 0 },
    });

    const journal = new LoopJournal(memoryWire(records), 'main', undefined, { attribution });
    observer.noteModel(context('high', 1));
    observer.noteModel(context('off', 2));
    attribution.noteModel('main', 0, 4, { model: 'example-model', provider: 'openai', isKfc: false });

    journal.append({ type: 'turn.started', promptIds: ['p0'], turnId: 0, trigger: 'normal' });
    for (const step of [1, 2, 3, 4]) {
      journal.append({ type: 'step.started', turnId: 0, step, stepId: `step-${String(step)}` });
      journal.append({ type: 'message.appended', turnId: 0, step, source: 'llm', message: assistant(`answer ${String(step)}`) });
      journal.append({ type: 'step.ended', turnId: 0, step, outcome: { type: 'done' } });
    }

    const stepEnds = records
      .filter((record) => record.type === 'context.append_loop_event')
      .map((record) => ContextAppendLoopEvent.schema.parse(JSON.parse(JSON.stringify(record))).event)
      .filter((event): event is Extract<LoopRecordedEvent, { type: 'step.end' }> => event.type === 'step.end');
    expect(stepEnds.map((event) => event.thinkingEffort)).toEqual(['high', 'off', undefined, undefined]);
  });

  it('commits TurnEnded through the dispatcher without publishing AgentLoopEvent before drain and flush', async () => {
    const persisted: WireRecord[] = [];
    const sessionBus = new EventBusService();
    const ix = new TestInstantiationService();
    ix.stub(ISessionEventBus, sessionBus);
    try {
      const wire = registerTestAgentWire(ix, 'wire/loop-journal-commit', {
        log: recordingWireLog(persisted),
        agentId: 'main',
        eventBus: sessionBus,
      });
      const bus = ix.createInstance(AgentEventBusView);
      ix.stub(IEventBus, bus);
      const dispatcher = registerTestEventDispatcher(ix);
      const modelSteps = [{
        step: 1,
        role: 'step' as const,
        model: 'test-model',
        provider: 'test',
        isKfc: false,
        requestId: 'req-1',
      }];
      const attribution = {
        turnSummary: vi.fn(() => ({
          requestId: 'req-1',
          replyModel: { provider: 'test', model: 'test-model' },
          modelSteps,
        })),
      } as unknown as ISessionRequestAttributionService;
      const journal = new LoopJournal(wire, 'main', dispatcher, { attribution });
      const order: string[] = [];
      const enqueued: string[] = [];
      let flushes = 0;
      const originalAppendRecord = wire.appendRecord.bind(wire);
      vi.spyOn(wire, 'appendRecord').mockImplementation((record, dehydrate) => {
        enqueued.push(record.type);
        order.push(`wire:${record.type}`);
        originalAppendRecord(record, dehydrate);
      });
      vi.spyOn(wire, 'flush').mockImplementation(async () => {
        flushes += 1;
      });
      let loopPublications = 0;
      bus.subscribe(AgentLoopEvent, () => { loopPublications += 1; });
      dispatcher.onDidCommit(TurnEnded, (committed) => {
        expect(enqueued).toEqual(['turn.prompt', 'turn.ended']);
        expect(flushes).toBe(0);
        expect(committed).toMatchObject({
          turnId: 0,
          reason: 'completed',
          durationMs: 42,
          stopReason: 'guard_stop',
          requestId: 'req-1',
          replyModel: { provider: 'test', model: 'test-model' },
          modelSteps,
          continuation: 'none',
        });
        order.push(`committed:turn.ended:${committed.reason}`);
        void dispatcher.dispatch(new TurnCancel({ agentId: 'main', turnId: 0, target: 'active', reason: 'aborted' }));
      });
      bus.subscribe(PromptCompleted, () => order.push('v2:PromptCompleted'));

      const event: Extract<LoopEmitted, { type: 'turn.ended' }> = {
        type: 'turn.ended',
        turnId: 0,
        outcome: { type: 'done' },
        continuation: 'none',
      };
      journal.append({ type: 'turn.started', promptIds: [], turnId: 0, trigger: 'normal' });
      const committed = journal.commitTurnEnded({
        event,
        result: { type: 'completed', steps: 1, truncated: false, stopReason: 'guard_stop' },
        durationMs: 42,
        requestId: 'req-1',
      });
      await dispatcher.dispatch(new PromptCompleted({
        agentId: 'main',
        promptId: 'p0',
        finishedAt: new Date(0).toISOString(),
        reason: 'completed',
      }));
      await committed;
      journal.append(event);
      await wire.settled();

      expect(loopPublications).toBe(0);
      expect(order).toEqual([
        'wire:turn.prompt',
        'wire:turn.ended',
        'committed:turn.ended:completed',
        'wire:turn.cancel',
        'v2:PromptCompleted',
      ]);
      expect(flushes).toBe(0);
      expect(persisted.filter((record) => record.type === 'turn.ended')).toEqual([
        expect.objectContaining({
          type: 'turn.ended',
          agentId: 'main',
          turnId: 0,
          reason: 'completed',
          durationMs: 42,
          stopReason: 'guard_stop',
          requestId: 'req-1',
          replyModel: { provider: 'test', model: 'test-model' },
          modelSteps,
          continuation: 'none',
        }),
      ]);
      journal.dispose();
    } finally {
      ix.dispose();
      sessionBus.dispose();
    }
  });
});

describe('restored context undo boundaries', () => {
  function userMessage(text: string, origin?: PromptOrigin): ContextMessage {
    return {
      role: 'user',
      content: [{ type: 'text', text }],
      ...(origin === undefined ? {} : { origin }),
    };
  }

  function assistantMessage(text: string): ContextMessage {
    return { role: 'assistant', content: [{ type: 'text', text }], toolCalls: [] };
  }

  function appendMessage(message: ContextMessage): WireRecord {
    return { type: 'context.append_message', message };
  }

  function loopEvent(event: LoopRecordedEvent): WireRecord {
    return { type: 'context.append_loop_event', event };
  }

  function assistantStep(uuid: string, text: string): WireRecord[] {
    return [
      loopEvent({ type: 'step.begin', uuid }),
      loopEvent({ type: 'content.part', stepUuid: uuid, part: { type: 'text', text } }),
      loopEvent({ type: 'step.end', uuid }),
    ];
  }

  function turnPrompt(text: string, promptId = text): WireRecord {
    return {
      type: 'turn.prompt',
      input: [{ type: 'text', text }],
      origin: { kind: 'user' },
      promptId,
      trigger: 'normal',
    };
  }

  function undo(count: number): WireRecord {
    return { type: 'context.undo', count };
  }

  function switchedUndo(baseLine: number, legacyUndoLine: number, turns: number): WireRecord[] {
    return [
      { type: 'agent.switched', branch: 'b1', reason: 'undo', base: { branch: 'main', line: baseLine }, turns, legacyUndoLine },
      undo(turns),
      { type: 'context.undone', turns, fromTurnId: 0 },
    ];
  }

  function texts(messages: readonly ContextMessage[]): string[] {
    return messages.map((message) =>
      message.content.map((part) => (part.type === 'text' ? part.text : `[${part.type}]`)).join(''),
    );
  }

  it('ignores unpaired legacy context.undo records without agent.switched', () => {
    const messages = restore1x([
      appendMessage(userMessage('message A')),
      appendMessage(assistantMessage('reply A')),
      turnPrompt('message B'),
      appendMessage(userMessage('message B')),
      appendMessage(assistantMessage('reply B')),
      undo(1),
    ]).input.messages!.map((entry) => contextFromHistoryEntry(entry));
    expect(texts(messages)).toEqual(['message A', 'reply A', 'message B', 'reply B']);
  });

  it('undo without compaction keeps the earlier exchange intact', () => {
    const messages = restore1x([
      appendMessage(userMessage('message A')),
      appendMessage(assistantMessage('reply A')),
      turnPrompt('message B'),
      appendMessage(userMessage('message B')),
      appendMessage(assistantMessage('reply B')),
      ...switchedUndo(2, 7, 1),
    ]).input.messages!.map((entry) => contextFromHistoryEntry(entry));
    expect(texts(messages)).toEqual(['message A', 'reply A']);
  });

  it('removes a pre-anchor image compression reminder owned by the undone prompt', () => {
    const messages = restore1x([
      appendMessage(
        userMessage('compressed image', {
          kind: 'injection',
          variant: 'image_compression',
          ownerPromptId: 'prompt-1',
        }),
      ),
      turnPrompt('undo me', 'prompt-1'),
      appendMessage({ ...userMessage('undo me', { kind: 'user' }), id: 'prompt-1' }),
      appendMessage(assistantMessage('undone answer')),
      ...switchedUndo(0, 6, 1),
      appendMessage(userMessage('keep me', { kind: 'user' })),
      appendMessage(assistantMessage('kept answer')),
    ]).input.messages!.map((entry) => contextFromHistoryEntry(entry));

    expect(texts(messages)).toEqual(['keep me', 'kept answer']);
  });

  it('removes injections owned by every removed prompt on multi-turn undo', () => {
    const records: WireRecord[] = [
      appendMessage(
        userMessage('injA', {
          kind: 'injection',
          variant: 'image_compression',
          ownerPromptId: 'p1',
        }),
      ),
      turnPrompt('u1', 'p1'),
      appendMessage({ ...userMessage('u1', { kind: 'user' }), id: 'p1' }),
      ...assistantStep('s1', 'a1'),
      appendMessage(
        userMessage('injB', {
          kind: 'injection',
          variant: 'image_compression',
          ownerPromptId: 'p2',
        }),
      ),
      turnPrompt('u2', 'p2'),
      appendMessage({ ...userMessage('u2', { kind: 'user' }), id: 'p2' }),
      ...assistantStep('s2', 'a2'),
      ...switchedUndo(0, 14, 2),
    ];
    const messages = restore1x(records).input.messages!.map((entry) => contextFromHistoryEntry(entry));
    expect(messages).toEqual([]);
  });

  it('keeps the older prompt injection when the removed prompt reuses its id', () => {
    const records: WireRecord[] = [
      appendMessage(
        userMessage('injA', {
          kind: 'injection',
          variant: 'image_compression',
          ownerPromptId: 'shared',
        }),
      ),
      appendMessage({ ...userMessage('u1', { kind: 'user' }), id: 'shared' }),
      ...assistantStep('s1', 'a1'),
      appendMessage(
        userMessage('injB', {
          kind: 'injection',
          variant: 'image_compression',
          ownerPromptId: 'shared',
        }),
      ),
      turnPrompt('u2', 'shared'),
      appendMessage({ ...userMessage('u2', { kind: 'user' }), id: 'shared' }),
      ...assistantStep('s2', 'a2'),
      ...switchedUndo(5, 13, 1),
    ];
    const messages = restore1x(records).input.messages!.map((entry) => contextFromHistoryEntry(entry));
    expect(texts(messages)).toEqual(['injA', 'u1', 'a1']);
    expect(messages.map((message) => ({
      role: message.role,
      content: message.content,
      toolCalls: message.role === 'assistant' ? message.toolCalls : undefined,
      toolCallId: message.role === 'tool' ? message.toolCallId : undefined,
      isError: message.isError,
      note: message.note,
    }))).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'injA' }] },
      { role: 'user', content: [{ type: 'text', text: 'u1' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'a1' }], toolCalls: [] },
    ]);
  });

  it('keeps injections not owned by any removed prompt across undo', () => {
    const messages = restore1x([
      appendMessage(userMessage('note', { kind: 'injection', variant: 'test' })),
      turnPrompt('u1'),
      appendMessage(userMessage('u1')),
      appendMessage(assistantMessage('a1')),
      ...switchedUndo(1, 6, 1),
    ]).input.messages!.map((entry) => contextFromHistoryEntry(entry));
    expect(texts(messages)).toEqual(['note']);
  });

  it('restores only the surviving exchange after clear and undo', () => {
    const records: WireRecord[] = [
      appendMessage(userMessage('u1')),
      ...assistantStep('s1', 'a1'),
      { type: 'context.clear' },
      appendMessage(userMessage('u2')),
      ...assistantStep('s2', 'a2'),
      turnPrompt('u3'),
      appendMessage(userMessage('u3')),
      ...assistantStep('s3', 'a3'),
      ...switchedUndo(9, 16, 1),
    ];
    const messages = restore1x(records).input.messages!;
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(texts(messages.map((entry) => contextFromHistoryEntry(entry)))).toEqual(['u2', 'a2']);
  });
});
