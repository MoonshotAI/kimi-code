import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { isLoopRecord, loopProjection, type LoopRecord } from '@moonshot-ai/core/loop/record';
import { replay } from '@moonshot-ai/core/store/projection';
import { describe, expect, it } from 'vitest';

import type { WireRecord } from '#/wire/record';
import { type Decoded1x, decodeLoopState1x, decode1xFile, decode1xRecords, TURN_ATTRIBUTION_SETTLED_TYPE } from '@moonshot-ai/agent-core-v2/wire/v1x';
import { restore1x } from './restore';
import { fromPersistentWireRecord } from '#/wire/v1x/index';

const fixturesDir = fileURLToPath(new URL('./fixtures', import.meta.url));

function messageSequenceOf(decoded: Decoded1x): string[] {
  type AppendedEvent = Extract<LoopEmitted, { type: 'message.appended' }>;
  return decoded.frames
    .filter((frame): frame is typeof frame & { event: AppendedEvent & { readonly message: NonNullable<AppendedEvent['message']> } } =>
      frame.event.type === 'message.appended' && frame.event.message !== undefined && frame.event.message !== null)
    .map(({ event }) => {
      const { message } = event;
      const label = message.role === 'assistant' && message.toolCalls.length > 0
        ? message.toolCalls.map((call) => call.name).join(',')
        : message.content[0]?.type === 'text'
          ? message.content[0].text
          : '';
      return `${message.role}:${label}@${event.turnId}`;
    });
}

function jsonStable(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

function assertPlainFrames(records: readonly WireRecord[]): Decoded1x {
  const decoded = decode1xRecords(records);
  expect(decoded.frames.map((frame) => frame.seq)).toEqual(decoded.frames.map((_, index) => index + 1));
  for (const frame of decoded.frames) {
    expect(Object.getPrototypeOf(frame.event)).toBe(Object.prototype);
    expect(frame.event.type).not.toBe('prompt.canceled');
  }
  const state = restore1x(records);
  expect(state.input.unfinished).toBeUndefined();
  return decoded;
}

describe('decode1x golden wire parity', () => {
  it.each(
    readdirSync(fixturesDir).filter((name) => name.endsWith('.wire.jsonl')).toSorted(),
  )('matches frozen 1.x restore baseline for %s', async (name) => {
    const text = await readFile(join(fixturesDir, name), 'utf8');
    const records = text.split('\n').filter(Boolean).map((line) => fromPersistentWireRecord(JSON.parse(line) as WireRecord));
    const decoded = assertPlainFrames(records);
    const state = restore1x(records);
    const expected = JSON.parse(await readFile(join(fixturesDir, 'golden-expected.json'), 'utf8'))[name];
    expect(expected).toBeDefined();
    expect(decoded.nextTurnId).toBe(expected.nextTurnId);
    expect(state.input.messages).toHaveLength(expected.messages);
    expect(state.profileBound).toBe(expected.profileBound);
    const canon = JSON.stringify({
      messages: state.input.messages,
      profile: state.input.profile ?? {},
      nextTurnId: state.input.nextTurnId,
      profileBound: state.profileBound,
    });
    expect(createHash('sha256').update(canon).digest('hex')).toBe(expected.sha256);

    const stamped = records.map((record, index) =>
      record.type === 'metadata' ? { ...record, created_at: 1000 } : { ...record, time: 1000 + index },
    );
    const filePath = join(fixturesDir, `${name}.tmp`);
    await writeFile(filePath, stamped.map((record) => JSON.stringify(record)).join('\n') + '\n', 'utf8');
    try {
      const fromFile = await decode1xFile(filePath);
      const expected = decode1xRecords(stamped.map(fromPersistentWireRecord));
      expect(jsonStable(fromFile.frames)).toEqual(jsonStable(expected.frames));
      expect(fromFile.nextTurnId).toBe(expected.nextTurnId);
    } finally {
      await rm(filePath, { force: true });
    }
  });
});

describe('decode1x boundary invariants', () => {
  it('does not fabricate a turn for startup-window withdrawal and reuses the withdrawn turnId', () => {
    const records: WireRecord[] = [
      { type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5', created_at: 1 },
      { type: 'turn.cancel', agentId: 'main', turnId: 0, target: 'queued', time: 2 },
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p1', trigger: 'normal', origin: { kind: 'user' }, input: [{ type: 'text', text: 'retry' }], time: 3 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p1', origin: { kind: 'user' }, content: [{ type: 'text', text: 'retry' }], toolCalls: [] }, time: 4 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', time: 5 },
    ];
    assertPlainFrames(records);
    const decoded = decode1xRecords(records);
    const starts = decoded.frames.filter((frame) => frame.event.type === 'turn.started');
    expect(starts).toHaveLength(1);
    expect(starts[0]!.event).toMatchObject({ turnId: 0, promptIds: ['p1'] });
  });

  it('keeps the monotonic nextTurnId high-water mark when undo is the final record before cold reopen', () => {
    const records: WireRecord[] = [
      { type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5', created_at: 1 },
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', origin: { kind: 'user' }, input: [{ type: 'text', text: 'keep' }], time: 2 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'keep' }], toolCalls: [] }, time: 3 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', time: 4 },
      { type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'p1', trigger: 'normal', origin: { kind: 'user' }, input: [{ type: 'text', text: 'undone' }], time: 5 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p1', origin: { kind: 'user' }, content: [{ type: 'text', text: 'undone' }], toolCalls: [] }, time: 6 },
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', time: 7 },
      { type: 'agent.switched', agentId: 'main', branch: 'b1', reason: 'undo', base: { branch: 'main', line: 4 }, turns: 1, legacyUndoLine: 9, time: 8 },
      { type: 'context.undo', agentId: 'main', count: 1, time: 9 },
      { type: 'context.undone', agentId: 'main', turns: 1, fromTurnId: 1, time: 10 },
    ];
    assertPlainFrames(records);
    const decoded = decode1xRecords(records);
    expect(decoded.nextTurnId).toBe(2);
    expect(decoded.frames.map((frame) => frame.event.type)).not.toContain('turn.resumed');
  });

  it('seals crashed open tool calls with the 1.x interrupted text and never resumes automatically', () => {
    const records: WireRecord[] = [
      { type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5', created_at: 1 },
      { type: 'turn.prompt', agentId: 'main', turnId: 2, promptId: 'p2', trigger: 'normal', origin: { kind: 'user' }, input: [{ type: 'text', text: 'run' }], time: 2 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p2', origin: { kind: 'user' }, content: [{ type: 'text', text: 'run' }], toolCalls: [] }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '2', step: 1 }, time: 4 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: 's1', turnId: '2', step: 1, part: { type: 'text', text: 'working' } }, time: 5 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's1', turnId: '2', step: 1, toolCallId: 'call_a', name: 'Bash', args: {} }, time: 6 },
    ];
    assertPlainFrames(records);
    const entries = decode1xRecords(records).frames.filter((frame): frame is typeof frame & { event: LoopRecord } => isLoopRecord(frame.event));
    const projected = replay(loopProjection(), entries);
    expect(projected.unfinished).toBeUndefined();
    const assistant = projected.messages[1]!;
    expect(assistant.role).toBe('assistant');
    expect(assistant.attributes?.partial).toBeUndefined();
    expect(projected.messages[2]).toMatchObject({
      role: 'tool',
      toolCallId: 'call_a',
      attributes: { isError: true },
      content: [{ type: 'text', text: 'Tool execution was interrupted before its result was recorded. Do not assume the tool completed successfully.' }],
    });
  });

  it('emits buffered step tool frames after the sealed assistant in live causal order', () => {
    const records: WireRecord[] = [
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }, time: 1 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's1', turnId: '0', step: 1, toolCallId: 'call_1', callIndex: 0, name: 'Read', args: { path: 'a' } }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.result', toolCallId: 'call_1', result: { output: 'ok', isError: false } }, time: 3 },
      {
        type: 'context.append_loop_event',
        agentId: 'main',
        event: { type: 'step.end', stepUuid: 's1', turnId: '0', step: 1, finishReason: 'tool_calls', usage: { inputOther: 10, output: 2, inputCacheRead: 0, inputCacheCreation: 0 }, requestId: 'req_1', llmFirstTokenLatencyMs: 12 },
        time: 4,
      },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', requestId: 'req_1', time: 5 },
    ];
    assertPlainFrames(records);
    const types = decode1xRecords(records).frames.map((frame) =>
      frame.event.type === 'message.appended' ? `message.appended:${(frame.event as Extract<LoopEmitted, { type: 'message.appended' }>).message?.role}` : frame.event.type,
    );
    expect(types).toEqual([
      'turn.started',
      'step.started',
      'llm.ended',
      'message.appended:assistant',
      'tool.started',
      'tool.ended',
      'message.appended:tool',
      'step.ended',
      'step.observed',
      TURN_ATTRIBUTION_SETTLED_TYPE,
      'turn.ended',
    ]);
  });

  function toolEndOutcomes(records: readonly WireRecord[]): Array<{ toolCallId: string; outcome: unknown }> {
    return assertPlainFrames(records).frames.flatMap((frame) =>
      frame.event.type === 'tool.ended'
        ? [{ toolCallId: (frame.event as Extract<LoopEmitted, { type: 'tool.ended' }>).toolCallId, outcome: (frame.event as Extract<LoopEmitted, { type: 'tool.ended' }>).outcome }]
        : [],
    );
  }

  it.each([
    ['Bash', 'Aborted before command started'],
    ['AskUserQuestion', 'Tool "AskUserQuestion" was aborted'],
    ['Task', 'The subagent was stopped before it finished by user.'],
  ])('projects a %s error result recorded after turn.cancel as aborted with its original output', (name, output) => {
    const outcomes = toolEndOutcomes([
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'run' }], time: 1 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's1', turnId: '0', step: 1, toolCallId: 'call_wait', callIndex: 0, name, args: {} }, time: 3 },
      { type: 'turn.cancel', agentId: 'main', turnId: 0, target: 'active', reason: 'user_cancelled', time: 4 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.result', toolCallId: 'call_wait', result: { output, isError: true } }, time: 5 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's1', uuid: 's1', turnId: '0', step: 1, finishReason: 'interrupted' }, time: 6 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'cancelled', time: 7 },
    ]);
    expect(outcomes).toEqual([
      { toolCallId: 'call_wait', outcome: { type: 'aborted', reason: 'user_cancelled', output, isError: true } },
    ]);
  });

  it('normalizes a legacy turn.cancel reason of "user" to user_cancelled', () => {
    const outcomes = toolEndOutcomes([
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'run' }], time: 1 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's1', turnId: '0', step: 1, toolCallId: 'call_legacy', callIndex: 0, name: 'Bash', args: {} }, time: 3 },
      { type: 'turn.cancel', agentId: 'main', turnId: 0, target: 'active', reason: 'user', time: 4 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.result', toolCallId: 'call_legacy', result: { output: 'Aborted before command started', isError: true } }, time: 5 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's1', uuid: 's1', turnId: '0', step: 1, finishReason: 'interrupted' }, time: 6 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'cancelled', time: 7 },
    ]);
    expect(outcomes).toEqual([
      { toolCallId: 'call_legacy', outcome: { type: 'aborted', reason: 'user_cancelled', output: 'Aborted before command started', isError: true } },
    ]);
  });

  it('keeps a tool that failed in an earlier step of the same turn as failed when a later step is cancelled', () => {
    const outcomes = toolEndOutcomes([
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'run' }], time: 1 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's1', turnId: '0', step: 1, toolCallId: 'call_fail', callIndex: 0, name: 'Bash', args: {} }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.result', toolCallId: 'call_fail', result: { output: 'exit code 1', isError: true } }, time: 4 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's1', uuid: 's1', turnId: '0', step: 1, finishReason: 'tool_calls' }, time: 5 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's2', turnId: '0', step: 2 }, time: 6 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's2', turnId: '0', step: 2, toolCallId: 'call_stop', callIndex: 0, name: 'Task', args: {} }, time: 7 },
      { type: 'turn.cancel', agentId: 'main', turnId: 0, target: 'active', reason: 'user_cancelled', time: 8 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.result', toolCallId: 'call_stop', result: { output: 'The subagent was stopped before it finished.', isError: true } }, time: 9 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's2', uuid: 's2', turnId: '0', step: 2, finishReason: 'interrupted' }, time: 10 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'cancelled', time: 11 },
    ]);
    expect(outcomes.map(({ toolCallId, outcome }) => [toolCallId, (outcome as { type: string }).type])).toEqual([
      ['call_fail', 'failed'],
      ['call_stop', 'aborted'],
    ]);
  });

  it('judges out-of-order parallel tool results by their wire position relative to turn.cancel, not flush order', () => {
    const outcomes = toolEndOutcomes([
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'run' }], time: 1 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's1', turnId: '0', step: 1, toolCallId: 'call_a', callIndex: 0, name: 'Task', args: {} }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's1', turnId: '0', step: 1, toolCallId: 'call_b', callIndex: 1, name: 'Bash', args: {} }, time: 4 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.result', toolCallId: 'call_b', result: { output: 'exit code 2', isError: true } }, time: 5 },
      { type: 'turn.cancel', agentId: 'main', turnId: 0, target: 'active', reason: 'user_cancelled', time: 6 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.result', toolCallId: 'call_a', result: { output: 'The subagent was stopped before it finished by user.', isError: true } }, time: 7 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's1', uuid: 's1', turnId: '0', step: 1, finishReason: 'interrupted' }, time: 8 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'cancelled', time: 9 },
    ]);
    expect(outcomes.map(({ toolCallId, outcome }) => [toolCallId, (outcome as { type: string }).type])).toEqual([
      ['call_a', 'aborted'],
      ['call_b', 'failed'],
    ]);
  });

  function bareUndoFixture(secondUndo = false): WireRecord[] {
    const turn = (id: number, promptId: string, text: string, answer: string, start: number): WireRecord[] => [
      { type: 'turn.prompt', agentId: 'main', turnId: id, promptId, trigger: 'normal', input: [{ type: 'text', text }], time: start },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: promptId, origin: { kind: 'user' }, content: [{ type: 'text', text }], toolCalls: [] }, time: start + 1 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: `s${id}`, turnId: String(id), step: 1 }, time: start + 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: `s${id}`, turnId: String(id), step: 1, part: { type: 'text', text: answer } }, time: start + 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: `s${id}`, uuid: `s${id}`, turnId: String(id), step: 1, finishReason: 'end_turn' }, time: start + 4 },
      { type: 'turn.ended', agentId: 'main', turnId: id, reason: 'completed', time: start + 5 },
    ];
    return [
      ...turn(0, 'p0', 'keep zero', 'answer zero', 1),
      ...turn(1, 'p1', 'take back one', 'answer one', 10),
      ...(secondUndo ? turn(2, 'p2', 'take back two', 'answer two', 20) : []),
      { type: 'context.undo', agentId: 'main', count: 1, time: 30 },
      ...(secondUndo ? [{ type: 'context.undo', agentId: 'main', count: 1, time: 31 } as WireRecord] : []),
      ...turn(secondUndo ? 3 : 2, 'p3', 'after undo', 'after answer', 40),
    ];
  }

  it('truncates unpaired legacy context.undo records on the restorable chain while keeping journal history intact', () => {
    const records = bareUndoFixture();
    expect(messageSequenceOf(assertPlainFrames(records))).toEqual([
      'user:keep zero@0',
      'assistant:answer zero@0',
      'user:after undo@2',
      'assistant:after answer@2',
    ]);
    const journal = decode1xRecords(records, { pruneHistory: false });
    expect(messageSequenceOf(journal as Decoded1x)).toContain('user:take back one@1');
  });

  it('applies consecutive unpaired legacy context.undo records cumulatively', () => {
    expect(messageSequenceOf(assertPlainFrames(bareUndoFixture(true)))).toEqual([
      'user:keep zero@0',
      'assistant:answer zero@0',
      'user:after undo@3',
      'assistant:after answer@3',
    ]);
  });

  it('does not double-truncate paired agent.switched undo records', () => {
    const records = bareUndoFixture();
    const switchIndex = records.findIndex((record) => record.type === 'context.undo');
    const paired: WireRecord[] = [
      ...records.slice(0, switchIndex),
      { type: 'agent.switched', agentId: 'main', branch: 'b1', reason: 'undo', base: { branch: 'main', line: 7 }, turns: 1, legacyUndoLine: switchIndex + 2, time: 30 },
      { type: 'context.undo', agentId: 'main', count: 1, time: 30 },
      { type: 'context.undone', agentId: 'main', turns: 1, fromTurnId: 1, time: 30 },
      ...records.slice(switchIndex + 1),
    ];
    expect(messageSequenceOf(assertPlainFrames(paired))).toEqual([
      'user:keep zero@0',
      'assistant:answer zero@0',
      'user:after undo@2',
      'assistant:after answer@2',
    ]);
  });

  it('does not fabricate llm.ended for hook-blocked steps without LLM evidence', () => {
    const records: WireRecord[] = [
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }, time: 1 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's1', turnId: '0', step: 1, finishReason: 'error' }, time: 2 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'failed', time: 3 },
    ];
    assertPlainFrames(records);
    expect(decode1xRecords(records).frames.map((frame) => frame.event.type)).not.toContain('llm.ended');
  });

  it('projects context.apply_compaction into the live CompactionCompleted result shape with wireLines', () => {
    const decoded = assertPlainFrames([
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', content: [{ type: 'text', text: 'keep this fact' }], origin: { kind: 'user' }, toolCalls: [] }, time: 1 },
      {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: 'Summary of earlier work.',
        compactedCount: 0,
        tokensBefore: 1200,
        tokensAfter: 300,
        keptUserMessageCount: 1,
        droppedCount: 0,
        retentionStrategy: 'head-tail-v1',
        wireLines: { start: 1, end: 2 },
        time: 2,
      },
    ]);
    const completed = decoded.frames.find((frame) => frame.event.type === 'compaction.completed');
    expect(completed?.event).toEqual({
      type: 'compaction.completed',
      agentId: 'main',
      result: {
        summary: 'Summary of earlier work.',
        compactedCount: 0,
        tokensBefore: 1200,
        tokensAfter: 300,
        keptUserMessageCount: 1,
        appendedInjectionCount: 0,
        droppedCount: 0,
        retentionStrategy: 'head-tail-v1',
      },
      wireLines: { start: 1, end: 2 },
    });
  });

  it('keeps post-compaction reminders before the assistant reply after a crashed question turn', () => {
    const records: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'first' }], time: 1 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'first' }], toolCalls: [] }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's0', turnId: '0', step: 1 }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: 's0', turnId: '0', step: 1, part: { type: 'text', text: 'draft' } }, time: 4 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's0', turnId: '0', step: 1, finishReason: 'end_turn' }, time: 5 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', time: 6 },
      { type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'p1', trigger: 'normal', input: [{ type: 'text', text: 'question' }], time: 7 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p1', origin: { kind: 'user' }, content: [{ type: 'text', text: 'question' }], toolCalls: [] }, time: 8 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '1', step: 1 }, time: 9 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's1', turnId: '1', step: 1, toolCallId: 'call_q', name: 'AskUserQuestion', args: {} }, time: 10 },
      { type: 'turn.prompt', agentId: 'main', turnId: 2, promptId: 'p2', trigger: 'normal', input: [{ type: 'text', text: 'correction' }], time: 11 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p2', origin: { kind: 'user' }, content: [{ type: 'text', text: 'correction' }], toolCalls: [] }, time: 12 },
      {
        type: 'context.apply_compaction',
        agentId: 'main',
        summary: 'Summary of earlier work.',
        compactedCount: 0,
        tokensBefore: 1200,
        tokensAfter: 300,
        keptUserMessageCount: 1,
        droppedCount: 0,
        retentionStrategy: 'head-tail-v1',
        time: 13,
      },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', origin: { kind: 'injection' }, content: [{ type: 'text', text: '<system-reminder>env</system-reminder>' }], toolCalls: [] }, time: 14 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's2', turnId: '2', step: 1 }, time: 15 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: 's2', turnId: '2', step: 1, part: { type: 'text', text: 'Staying local.' } }, time: 16 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's2', turnId: '2', step: 1, finishReason: 'end_turn' }, time: 17 },
      { type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', time: 18 },
    ];
    const decoded = assertPlainFrames(records);
    const turnBoundaries = decoded.frames
      .filter((frame): frame is typeof frame & { event: Extract<LoopEmitted, { type: 'turn.started' | 'turn.ended' }> } =>
        frame.event.type === 'turn.started' || frame.event.type === 'turn.ended')
      .map((frame) => `${frame.event.type}:${frame.event.turnId}`);
    expect(turnBoundaries).toEqual([
      'turn.started:0',
      'turn.ended:0',
      'turn.started:1',
      'turn.ended:1',
      'turn.started:2',
      'turn.ended:2',
    ]);

    const messages = restore1x(records).input.messages;
    const tail = messages.slice(-3).map((message) => ({
      role: message.role,
      text: message.content[0]?.type === 'text' ? message.content[0].text : '',
    }));
    expect(tail).toEqual([
      { role: 'user', text: 'correction' },
      { role: 'user', text: '<system-reminder>env</system-reminder>' },
      { role: 'assistant', text: 'Staying local.' },
    ]);
    expect(messageSequenceOf(decoded)).toEqual([
      'user:first@0',
      'assistant:draft@0',
      'user:question@1',
      'assistant:AskUserQuestion@1',
      'tool:Tool execution was interrupted before its result was recorded. Do not assume the tool completed successfully.@1',
      'user:correction@2',
      'user:<system-reminder>env</system-reminder>@2',
      'assistant:Staying local.@2',
    ]);
    const crashedEnd = decoded.frames.find((frame) => frame.event.type === 'turn.ended' && frame.event.turnId === 1);
    expect(crashedEnd?.event).toMatchObject({ outcome: { type: 'aborted' } });
  });

  it('buffers mid-step hook reminders behind the sealed assistant and tool results in frames', () => {
    const records: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'run' }], time: 1 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'run' }], toolCalls: [] }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's0', turnId: '0', step: 1 }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's0', turnId: '0', step: 1, toolCallId: 'call_bash', name: 'Bash', args: { command: 'true' } }, time: 4 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.result', stepUuid: 's0', turnId: '0', step: 1, toolCallId: 'call_bash', result: { output: 'ok' } }, time: 5 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', origin: { kind: 'hook_result' }, content: [{ type: 'text', text: '<system-reminder>PostToolUse</system-reminder>' }], toolCalls: [] }, time: 6 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's0', turnId: '0', step: 1, finishReason: 'tool_use' }, time: 7 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '0', step: 2 }, time: 8 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: 's1', turnId: '0', step: 2, part: { type: 'text', text: 'done' } }, time: 9 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's1', turnId: '0', step: 2, finishReason: 'end_turn' }, time: 10 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', time: 11 },
    ];
    const decoded = assertPlainFrames(records);
    expect(messageSequenceOf(decoded)).toEqual([
      'user:run@0',
      'assistant:Bash@0',
      'tool:ok@0',
      'user:<system-reminder>PostToolUse</system-reminder>@0',
      'assistant:done@0',
    ]);
  });

  it('keeps legacy mid-step tool append_messages ordered after their assistant tool call in frames', () => {
    const records: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'legacy' }], time: 1 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'legacy' }], toolCalls: [] }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's0', turnId: '0', step: 1 }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's0', turnId: '0', step: 1, toolCallId: 'call_read', name: 'Read', args: { file_path: 'a.ts' } }, time: 4 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'tool', toolCallId: 'call_read', content: [{ type: 'text', text: 'legacy tool output' }] }, time: 5 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's0', turnId: '0', step: 1, finishReason: 'end_turn' }, time: 6 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', time: 7 },
    ];
    const decoded = assertPlainFrames(records);
    expect(messageSequenceOf(decoded)).toEqual([
      'user:legacy@0',
      'assistant:Read@0',
      'tool:legacy tool output@0',
    ]);
  });

  it('salvages corrupt lines, reports observers, and clamps nextTurnId under turnLimit in decode1xFile', async () => {
    const source = await readFile(join(fixturesDir, 'retract-steer-resume-fork__session1-main.wire.jsonl'), 'utf8');
    const records = source.split('\n').filter(Boolean).map((line, index) => {
      const record = JSON.parse(line) as WireRecord;
      return record.type === 'metadata' ? { ...record, created_at: 1000 } : { ...record, time: 1000 + index };
    });
    const lines = records.map((record) => JSON.stringify(record));
    lines.splice(3, 0, '{corrupt json line');
    const path = join(tmpdir(), `decode1x-${process.pid}-${Date.now()}.wire.jsonl`);
    await writeFile(path, lines.join('\n') + '\n', 'utf8');
    try {
      const observed: number[] = [];
      const corrupt: number[] = [];
      const decoded = await decode1xFile(path, {
        onRecord: (_record, line) => { observed.push(line); },
        onCorruptLine: (line) => { corrupt.push(line); },
      });
      expect(corrupt).toEqual([4]);
      expect(decoded.skippedLines).toEqual([4]);
      expect(decoded.warnings?.[0]).toContain('lines 4');
      expect(observed).toHaveLength(records.length);

      const limited = await decode1xFile(path, { turnLimit: 1 });
      expect(limited.frames.length).toBeGreaterThan(0);
      expect(limited.frames.length).toBeLessThan(decoded.frames.length);
      expect(limited.nextTurnId).toBeLessThanOrEqual(decoded.nextTurnId);
    } finally {
      await rm(path, { force: true });
    }
  });

  it('assigns monotonic turnIds for legacy turn.prompt records omitting turnId', () => {
    const single: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'hi' }], time: 1 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }], toolCalls: [] }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's0', turnId: '0', step: 1 }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: 's0', turnId: '0', step: 1, part: { type: 'text', text: 'hello' } }, time: 4 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's0', turnId: '0', step: 1, finishReason: 'end_turn' }, time: 5 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', time: 6 },
    ];
    const decodedSingle = assertPlainFrames(single);
    expect(decodedSingle.frames.filter((frame) => frame.event.type === 'turn.started').map((frame) => (frame.event as { turnId: number }).turnId)).toEqual([0]);
    expect(decodedSingle.nextTurnId).toBe(1);

    const consecutiveUnclosed: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'first' }], time: 1 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'first' }], toolCalls: [] }, time: 2 },
      { type: 'turn.prompt', agentId: 'main', promptId: 'p1', trigger: 'normal', input: [{ type: 'text', text: 'second' }], time: 3 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p1', origin: { kind: 'user' }, content: [{ type: 'text', text: 'second' }], toolCalls: [] }, time: 4 },
    ];
    const decodedUnclosed = assertPlainFrames(consecutiveUnclosed);
    const boundaries = decodedUnclosed.frames
      .filter((frame): frame is typeof frame & { event: Extract<LoopEmitted, { type: 'turn.started' | 'turn.ended' }> } =>
        frame.event.type === 'turn.started' || frame.event.type === 'turn.ended')
      .map((frame) => `${frame.event.type}:${frame.event.turnId}`);
    expect(boundaries).toEqual([
      'turn.started:0',
      'turn.ended:0',
      'turn.started:1',
      'turn.ended:1',
    ]);
    expect(decodedUnclosed.nextTurnId).toBe(2);
  });

  it('does not settle unbuffered pending tool calls during legacy compaction cuts', () => {
    const records: WireRecord[] = [
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', content: [{ type: 'text', text: 'First' }], toolCalls: [] }, time: 1 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's0', step: 1 }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's0', toolCallId: 'call_a', name: 'Read', args: { file_path: 'a.ts' } }, time: 3 },
      { type: 'context.apply_compaction', agentId: 'main', compactedCount: 2, summary: 'Earlier', time: 4 },
    ];
    const state = restore1x(records);
    expect(state.input.messages).toHaveLength(1);
    expect(state.input.messages[0]).toMatchObject({ role: 'user' });
    expect(state.input.messages[0]!.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Earlier') });
  });

  it('clears requestingStep on mid-tool events so manual compaction after crash does not reopen the step', () => {
    const records: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'go' }], time: 1 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'go' }], toolCalls: [] }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's1', turnId: '0', step: 1, toolCallId: 'call_a', name: 'Read', args: {} }, time: 4 },
      { type: 'context.apply_compaction', agentId: 'main', compactedCount: 2, summary: 'Compacted', time: 5 },
    ];
    const decoded = assertPlainFrames(records);
    const compactionIndex = decoded.frames.findIndex((frame) => frame.event.type === 'compaction.completed');
    expect(compactionIndex).toBeGreaterThanOrEqual(0);
    expect(decoded.frames.slice(compactionIndex + 1).some((frame) => frame.event.type === 'step.started')).toBe(false);
    const state = restore1x(records);
    expect(state.input.messages).toHaveLength(1);
    expect(state.input.messages[0]!.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Compacted') });
  });

  it('does not drop content.part when legacy step.begin omits turnId and content.part carries one', () => {
    const records: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'hi' }], time: 1 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }], toolCalls: [] }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's0', step: 1 }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: 's0', turnId: '1', step: 1, part: { type: 'text', text: 'kept text' } }, time: 4 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's0', turnId: '1', step: 1, finishReason: 'end_turn' }, time: 5 },
    ];
    const decoded = assertPlainFrames(records);
    expect(messageSequenceOf(decoded)).toEqual([
      'user:hi@0',
      'assistant:kept text@0',
    ]);
  });

  it('preserves physical line numbers for agent.switched and paired context.undo across blank and corrupt lines', async () => {
    const lines = [
      JSON.stringify({ type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5', created_at: 1 }),
      '',
      '{corrupt json line',
      JSON.stringify({ type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'keep' }], time: 2 }),
      JSON.stringify({ type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'keep' }], toolCalls: [] }, time: 3 }),
      JSON.stringify({ type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', time: 4 }),
      JSON.stringify({ type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'p1', trigger: 'normal', input: [{ type: 'text', text: 'undone' }], time: 5 }),
      JSON.stringify({ type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p1', origin: { kind: 'user' }, content: [{ type: 'text', text: 'undone' }], toolCalls: [] }, time: 6 }),
      JSON.stringify({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', time: 7 }),
      JSON.stringify({ type: 'agent.switched', agentId: 'main', branch: 'b1', reason: 'undo', base: { branch: 'main', line: 6 }, turns: 1, legacyUndoLine: 11, time: 8 }),
      JSON.stringify({ type: 'context.undo', agentId: 'main', count: 1, time: 9 }),
      JSON.stringify({ type: 'context.undone', agentId: 'main', turns: 1, fromTurnId: 1, time: 10 }),
    ];
    const path = join(tmpdir(), `decode1x-lines-${process.pid}-${Date.now()}.wire.jsonl`);
    await writeFile(path, lines.join('\n') + '\n', 'utf8');
    try {
      const decoded = await decode1xFile(path);
      expect(decoded.skippedLines).toEqual([3]);
      expect(messageSequenceOf(decoded)).toEqual(['user:keep@0']);
      expect(decoded.nextTurnId).toBe(2);
    } finally {
      await rm(path, { force: true });
    }
  });

  it('includes the opening turn.started and counts legacy user messages without origin under turnLimit', async () => {
    const lines = [
      JSON.stringify({ type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5', created_at: 1 }),
      JSON.stringify({ type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'older' }], time: 2 }),
      JSON.stringify({ type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', content: [{ type: 'text', text: 'older' }], toolCalls: [] }, time: 3 }),
      JSON.stringify({ type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', time: 4 }),
      JSON.stringify({ type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'p1', trigger: 'normal', input: [{ type: 'text', text: 'latest' }], time: 5 }),
      JSON.stringify({ type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p1', content: [{ type: 'text', text: 'latest' }], toolCalls: [] }, time: 6 }),
      JSON.stringify({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', time: 7 }),
    ];
    const path = join(tmpdir(), `decode1x-limit-${process.pid}-${Date.now()}.wire.jsonl`);
    await writeFile(path, lines.join('\n') + '\n', 'utf8');
    try {
      const limited = await decode1xFile(path, { turnLimit: 1 });
      expect(limited.frames[0]?.event).toMatchObject({ type: 'turn.started', turnId: 1 });
      expect(messageSequenceOf(limited)).toEqual(['user:latest@1']);
    } finally {
      await rm(path, { force: true });
    }
  });

  it('passes persistent-decoded records to onRecord and flags truncated tails and payload decode failures', async () => {
    const path = join(tmpdir(), `decode1x-hooks-${process.pid}-${Date.now()}.wire.jsonl`);
    const lines = [
      '{"type":"metadata","protocol_version":"1.5","created_at":1}',
      '{"type":"context.append_message","message":{"role":"user","content":[{"type":"image_url","imageUrl":{"url":"data:image/png;base64,AAA"}}],"origin":{"kind":"user"}},"time":2}',
      '{"type":"context.append_message","message":null,"time":3}',
      '{bad json',
      '{"type":"permission.set_mode","mode":"auto","time":4}',
      '{"type":"context.append_messa',
    ];
    await writeFile(path, lines.join('\n'), 'utf8');
    try {
      const rawParts: unknown[] = [];
      const preparedParts: unknown[] = [];
      const corrupt: Array<[number, boolean]> = [];
      const preparedRecords: WireRecord[] = [];
      const decoded = await decode1xFile(path, {
        onRecord: (raw, _line, _offset, prepared) => {
          preparedRecords.push(prepared);
          if (raw.type !== 'context.append_message') return;
          rawParts.push((raw['message'] as { content: unknown[] }).content[0]);
          preparedParts.push((prepared['message'] as { content: unknown[] }).content[0]);
          expect((prepared['message'] as { origin?: { kind: string } }).origin?.kind).toBe('user');
        },
        onCorruptLine: (line, truncatedTail) => { corrupt.push([line, truncatedTail]); },
      });
      expect(rawParts).toEqual([{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAA' } }]);
      expect(preparedParts).toEqual([{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAA' } }]);
      expect(() => decode1xRecords(preparedRecords)).not.toThrow();
      expect(corrupt).toEqual([[3, false], [4, false], [6, true]]);
      expect(decoded.skippedLines).toEqual([3, 4, 6]);
      expect(decoded.frames.some((frame) => frame.event.type === 'permission.set_mode')).toBe(true);
    } finally {
      await rm(path, { force: true });
    }
  });

  it('orders step-internal domain frames after the sealed assistant message', () => {
    const records: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'go' }], time: 1 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's0', turnId: '0', step: 1 }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: 's0', turnId: '0', step: 1, part: { type: 'text', text: 'working' } }, time: 3 },
      { type: 'permission.set_mode', agentId: 'main', mode: 'auto', time: 4 },
      { type: 'tools.update_store', agentId: 'main', key: 'todo', value: [{ title: 't', status: 'pending' }], time: 5 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's0', turnId: '0', step: 1, finishReason: 'end_turn' }, time: 6 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', time: 7 },
    ];
    const decoded = decode1xRecords(records);
    const types = decoded.frames.map((frame) => frame.event.type);
    const assistantIndex = types.indexOf('message.appended');
    expect(assistantIndex).toBeGreaterThanOrEqual(0);
    expect(types.indexOf('permission.set_mode')).toBeGreaterThan(assistantIndex);
    expect(types.indexOf('tools.update_store')).toBeGreaterThan(assistantIndex);
  });

  it('preserves explicit empty promptIds on unrecorded turn.ended records', () => {
    const decoded = decode1xRecords([
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'blocked', promptIds: [], time: 1 },
      { type: 'turn.prompt', agentId: 'main', turnId: 1, trigger: 'continue', input: [], time: 2 },
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', time: 3 },
    ]);
    const endedFrames = decoded.frames
      .filter((frame) => frame.event.type === 'turn.ended')
      .map((frame) => frame.event);
    expect(endedFrames).toHaveLength(2);
    expect(endedFrames[0]).toMatchObject({ type: 'turn.ended', turnId: 0, promptIds: [] });
    expect(endedFrames[1]).not.toHaveProperty('promptIds');
  });
});

describe('decode1x P4-d canonical frame fidelity', () => {
  it('emits block-level llm.part_sealed and step.observed frames with pure JSON fallback errors', () => {
    const records: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'hi' }], time: 1 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }], toolCalls: [] }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 'step-uuid-1', turnId: '0', step: 1 }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: 'step-uuid-1', turnId: '0', step: 1, block: 0, startedAt: 100, durationMs: 40, part: { type: 'think', think: 'planning' } }, time: 4 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: 'step-uuid-1', turnId: '0', step: 1, part: { type: 'text', text: 'answer' } }, time: 5 },
      {
        type: 'context.append_loop_event',
        agentId: 'main',
        event: {
          type: 'step.end',
          stepUuid: 'step-uuid-1',
          uuid: 'step-uuid-1',
          turnId: '0',
          step: 1,
          finishReason: 'error',
          provider: 'anthropic',
          protocol: 'messages',
          model: 'claude-test',
          thinkingEffort: 'high',
          llmFirstTokenLatencyMs: 12,
          llmStreamDurationMs: 88,
        },
        time: 6,
      },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'failed', time: 7 },
    ];
    const decoded = assertPlainFrames(records);
    const sealed = decoded.frames.filter((frame) => frame.event.type === 'llm.part_sealed').map((frame) => frame.event);
    expect(sealed).toEqual([
      { type: 'llm.part_sealed', turnId: 0, step: 1, stepId: 'step-uuid-1', block: 0, part: { type: 'think', think: 'planning' }, startedAt: 100, durationMs: 40 },
      { type: 'llm.part_sealed', turnId: 0, step: 1, stepId: 'step-uuid-1', block: 1, part: { type: 'text', text: 'answer' } },
    ]);
    const observed = decoded.frames.find((frame) => frame.event.type === 'step.observed')?.event;
    expect(observed).toEqual({
      type: 'step.observed',
      turnId: 0,
      step: 1,
      stepId: 'step-uuid-1',
      provider: 'anthropic',
      protocol: 'messages',
      model: 'claude-test',
      thinkingEffort: 'high',
      timing: { firstTokenLatencyMs: 12, streamDurationMs: 88 },
    });
    const outcomeErrors = decoded.frames.flatMap((frame) => {
      if (!('outcome' in frame.event)) return [];
      const outcome = frame.event.outcome as { error?: unknown } | undefined;
      return outcome !== undefined && typeof outcome === 'object' && 'error' in outcome && outcome.error !== undefined
        ? [outcome.error]
        : [];
    });
    expect(outcomeErrors.length).toBeGreaterThan(0);
    for (const error of outcomeErrors) {
      expect(Object.getPrototypeOf(error)).toBe(Object.prototype);
    }
  });

  it('preserves persisted blocked error payloads and full_compaction.cancel error cause chains as plain data', () => {
    const persistedError = {
      code: 'hook.blocked',
      name: 'Error2',
      message: 'denied by hook',
      retryable: false,
      details: { hookId: 'guard' },
    };
    const records: WireRecord[] = [
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'blocked', promptIds: ['p0'], error: persistedError, time: 1 },
      {
        type: 'full_compaction.cancel',
        agentId: 'main',
        error: { code: 'compact.failed', message: 'upstream unavailable', cause: { statusCode: 503, requestId: 'req_1' } },
        time: 2,
      },
    ];
    const decoded = assertPlainFrames(records);
    const ended = decoded.frames.find((frame) => frame.event.type === 'turn.ended')?.event as Extract<LoopEmitted, { type: 'turn.ended' }>;
    expect(ended.outcome).toEqual({
      type: 'blocked',
      at: 'turn.starting',
      cause: { by: 'hook', reason: 'blocked', message: 'denied by hook' },
    });
    expect('error' in ended.outcome).toBe(false);
    expect(decoded.turnErrors[0]).toEqual(persistedError);
    expect(Object.getPrototypeOf(decoded.turnErrors[0])).toBe(Object.prototype);
    const cancelled = decoded.frames.find((frame) => frame.event.type === 'compaction.cancelled')?.event;
    expect(cancelled).toEqual({
      type: 'compaction.cancelled',
      agentId: 'main',
      error: { code: 'compact.failed', message: 'upstream unavailable', cause: { statusCode: 503, requestId: 'req_1' } },
    });
  });

  it('keeps contextSummary on compaction.completed and flushes buffered domain frames before context.settled', () => {
    const records: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'q' }], time: 1 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'q' }], toolCalls: [] }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's0', turnId: '0', step: 1 }, time: 3 },
      { type: 'interaction.request', agentId: 'main', id: 'ix1', toolCallId: 'tc1', kind: 'approval', request: { toolName: 'Bash' }, time: 4 },
      { type: 'subagent.spawned', agentId: 'main', subagentId: 'sub1', parentToolCallId: 'tc1', time: 5 },
      { type: 'task.started', agentId: 'main', info: { taskId: 'task1', parentToolCallId: 'tc1' }, time: 6 },
      {
        type: 'context.apply_compaction',
        agentId: 'main',
        contextSummary: 'legacy context summary',
        compactedCount: 1,
        tokensBefore: 100,
        tokensAfter: 40,
        time: 7,
      },
    ];
    const decoded = assertPlainFrames(records);
    const types = decoded.frames.map((frame) => frame.event.type);
    const settledIndex = types.indexOf('context.settled');
    expect(settledIndex).toBeGreaterThan(0);
    for (const type of ['interaction.request', 'subagent.spawned', 'task.started']) {
      const index = types.indexOf(type);
      expect(index, `${type} must not be dropped at apply_compaction`).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(settledIndex);
    }
    const completed = decoded.frames.find((frame) => frame.event.type === 'compaction.completed')?.event as { result?: { contextSummary?: string } };
    expect(completed.result?.contextSummary).toBe('legacy context summary');
  });

  it('tolerates unclosed streamed function content.parts without aborting the decode', () => {
    const raw: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'run' }], time: 1 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'run' }], toolCalls: [] }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's0', turnId: '0', step: 1 }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: 's0', turnId: '0', step: 1, part: { type: 'function', _streamIndex: 0 } }, time: 4 },
      { type: 'turn.cancel', agentId: 'main', turnId: 0, target: 'active', reason: 'user_cancelled', time: 5 },
    ];
    const hydrated = raw.map((record) => fromPersistentWireRecord(record));
    for (const input of [raw, hydrated]) {
      expect(() => decode1xRecords(input)).not.toThrow();
      const state = decodeLoopState1x(decode1xRecords(input));
      expect(state.input.messages.map((message) => message.role)).toEqual(['user']);
    }
  });
});

describe('decode1x P4-d frame ordering invariants', () => {
  it('flushes llm.part_sealed atomically after the sealed step assistant and before tool frames', () => {
    const records: WireRecord[] = [
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'p0', trigger: 'normal', input: [{ type: 'text', text: 'run' }], time: 1 },
      { type: 'context.append_message', agentId: 'main', message: { role: 'user', id: 'p0', origin: { kind: 'user' }, content: [{ type: 'text', text: 'run' }], toolCalls: [] }, time: 2 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }, time: 3 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'content.part', stepUuid: 's1', turnId: '0', step: 1, block: 0, part: { type: 'think', think: 'check file' } }, time: 4 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.call', stepUuid: 's1', turnId: '0', step: 1, toolCallId: 'tc1', callIndex: 0, name: 'Read', args: {} }, time: 5 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.result', toolCallId: 'tc1', result: { output: 'ok', isError: false } }, time: 6 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's1', uuid: 's1', turnId: '0', step: 1, finishReason: 'tool_calls' }, time: 7 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed', time: 8 },
    ];
    const decoded = assertPlainFrames(records);
    const order = decoded.frames.map((frame) => {
      const event = frame.event;
      if (event.type === 'message.appended') return `message.appended:${(event as Extract<LoopEmitted, { type: 'message.appended' }>).message?.role}`;
      if (event.type === 'llm.part_sealed') return `llm.part_sealed:${(event as { block: number }).block}`;
      return event.type;
    });
    expect(order).toEqual([
      'turn.started',
      'message.appended:user',
      'step.started',
      'llm.ended',
      'message.appended:assistant',
      'llm.part_sealed:0',
      'tool.started',
      'tool.ended',
      'message.appended:tool',
      'step.ended',
      'turn.ended',
      'prompt.completed',
    ]);
  });
});

describe('decode1xFile bestEffortUnknownVersion diagnostic isolation', () => {
  it('keeps strict mode throwing on unknown versions, and emits only diagnostic onRecord data with empty frames in best-effort mode', async () => {
    const lines = [
      '{"type":"metadata","protocol_version":"0.9","created_at":1}',
      '{"type":"turn.prompt","agentId":"main","turnId":0,"promptId":"p0","trigger":"normal","input":[{"type":"text","text":"hello"}],"time":2}',
      '{"type":"context.append_message","agentId":"main","message":{"role":"user","id":"p0","origin":{"kind":"user"},"content":[{"type":"text","text":"hello"}],"toolCalls":[]},"time":3}',
    ];
    const path = join(tmpdir(), `decode1x-best-effort-${process.pid}-${Date.now()}.wire.jsonl`);
    await writeFile(path, lines.join('\n') + '\n', 'utf8');
    try {
      await expect(decode1xFile(path)).rejects.toMatchObject({ code: 'wire.migration_missing' });

      const seenVersions: string[] = [];
      const seenMessages: string[] = [];
      const observed: string[] = [];
      const decoded = await decode1xFile(path, {
        bestEffortUnknownVersion: (version, error) => {
          seenVersions.push(version);
          seenMessages.push(error.message);
        },
        onRecord: (record) => { observed.push(record.type); },
      });
      expect(seenVersions).toEqual(['0.9']);
      expect(seenMessages[0]).toContain('0.9');
      expect(observed).toEqual(['metadata', 'turn.prompt', 'context.append_message']);
      expect(decoded.degraded).toBe(true);
      expect(decoded.frames).toEqual([]);
      expect(decoded.nextTurnId).toBe(0);
      expect(decoded.toolStore).toEqual({});
      expect(decoded.turnErrors).toEqual({});
    } finally {
      await rm(path, { force: true });
    }
  });

  it('does not relax min_protocol_version gates under bestEffortUnknownVersion', async () => {
    const path = join(tmpdir(), `decode1x-too-new-${process.pid}-${Date.now()}.wire.jsonl`);
    await writeFile(path, '{"type":"metadata","protocol_version":"9.9","min_protocol_version":"9.9","created_at":1}\n', 'utf8');
    try {
      await expect(decode1xFile(path, { bestEffortUnknownVersion: () => {} })).rejects.toMatchObject({ code: 'wire.version_too_low' });
    } finally {
      await rm(path, { force: true });
    }
  });
});
