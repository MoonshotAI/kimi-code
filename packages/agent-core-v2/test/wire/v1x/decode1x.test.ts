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
import { type Decoded1x, decode1xFile, decode1xRecords, TURN_ATTRIBUTION_SETTLED_TYPE } from '@moonshot-ai/agent-core-v2/wire/v1x';
import { restore1x } from './restore';
import { fromPersistentWireRecord } from '#/wire/v1x/messageCodec';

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
      TURN_ATTRIBUTION_SETTLED_TYPE,
      'turn.ended',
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
