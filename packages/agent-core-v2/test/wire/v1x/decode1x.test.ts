import { readdirSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { isLoopRecord, loopProjection, type LoopRecord } from '@moonshot-ai/core/loop/record';
import { replay } from '@moonshot-ai/core/store/projection';
import { describe, expect, it } from 'vitest';

import { restoreLoopJournal } from '#/agent/loop/journal';
import { parseTree } from '#/wire/tree/tree';
import { restorableChain } from '#/wire/tree/fork';
import type { WireRecord } from '#/wire/record';
import { decode1xFile, decode1xRecords, TURN_ATTRIBUTION_SETTLED_TYPE } from '@moonshot-ai/agent-core-v2/wire/v1x';
import { fromPersistentWireRecord } from '#/wire/v1x/messageCodec';

const fixturesDir = fileURLToPath(new URL('./fixtures', import.meta.url));

function jsonStable(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

export function assertDecodeParity(rawRecords: readonly WireRecord[]): void {
  const runtime = rawRecords.map((record) => fromPersistentWireRecord(record));
  const lines = runtime.map((record, index) => ({ record, line: index + 1 }));
  const chain = restorableChain(lines, parseTree(lines, lines.length)).map(({ record }) => record);
  const baseline = restoreLoopJournal(chain);

  const decoded = decode1xRecords(rawRecords);
  for (const frame of decoded.frames) {
    expect(Object.getPrototypeOf(frame.event)).toBe(Object.prototype);
    expect(frame.event.type).not.toBe('prompt.canceled');
  }
  const entries = decoded.frames.filter((frame): frame is typeof frame & { event: LoopRecord } => isLoopRecord(frame.event));
  const projected = replay(loopProjection(), entries);

  expect(jsonStable(projected.messages)).toEqual(jsonStable(baseline.input.messages));
  expect(Math.max(projected.nextTurnId, decoded.nextTurnId)).toBe(baseline.input.nextTurnId);
  expect(jsonStable(projected.profile)).toEqual(jsonStable(baseline.input.profile ?? {}));
  expect(projected.unfinished).toBeUndefined();
}

describe('decode1x golden wire parity', () => {
  it.each(
    readdirSync(fixturesDir).filter((name) => name.endsWith('.wire.jsonl')).toSorted(),
  )('matches restoreLoopJournal and loopProjection for %s', async (name) => {
    const text = await readFile(join(fixturesDir, name), 'utf8');
    const records = text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as WireRecord);
    assertDecodeParity(records);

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
    assertDecodeParity(records);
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
    assertDecodeParity(records);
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
    assertDecodeParity(records);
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
    assertDecodeParity(records);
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
      'turn.ended',
      TURN_ATTRIBUTION_SETTLED_TYPE,
    ]);
  });

  it('does not fabricate llm.ended for hook-blocked steps without LLM evidence', () => {
    const records: WireRecord[] = [
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.begin', uuid: 's1', turnId: '0', step: 1 }, time: 1 },
      { type: 'context.append_loop_event', agentId: 'main', event: { type: 'step.end', stepUuid: 's1', turnId: '0', step: 1, finishReason: 'error' }, time: 2 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'failed', time: 3 },
    ];
    assertDecodeParity(records);
    expect(decode1xRecords(records).frames.map((frame) => frame.event.type)).not.toContain('llm.ended');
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
});
