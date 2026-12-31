import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { describe, expect, it } from 'vitest';

import { decode1xRecords } from '@moonshot-ai/agent-core-v2/wire/v1x';
import { normalizeLegacyTurnSteerRecords } from '#/wire/human';
import type { WireRecord } from '#/wire/record';
import { restore1x } from './v1x/restore';

let clock = 100;
const rec = (type: string, payload: Record<string, unknown>): WireRecord => ({ type, agentId: 'main', ...payload, time: clock++ });
const prompt = (turnId: number, promptId: string, text: string): WireRecord[] => [
  rec('turn.prompt', { turnId, promptId, trigger: 'normal', origin: { kind: 'user' }, input: [{ type: 'text', text }] }),
  rec('context.append_message', { message: { role: 'user', id: promptId, origin: { kind: 'user' }, content: [{ type: 'text', text }], toolCalls: [] } }),
];
const begin = (uuid: string, step: number, turnId = 1): WireRecord =>
  rec('context.append_loop_event', { event: { type: 'step.begin', uuid, turnId: String(turnId), step } });
const part = (uuid: string, step: number, text: string, turnId = 1): WireRecord =>
  rec('context.append_loop_event', { event: { type: 'content.part', stepUuid: uuid, turnId: String(turnId), step, part: { type: 'text', text } } });
const end = (uuid: string, step: number, extra: Record<string, unknown> = {}, turnId = 1): WireRecord =>
  rec('context.append_loop_event', { event: { type: 'step.end', uuid, stepUuid: uuid, turnId: String(turnId), step, finishReason: 'end_turn', ...extra } });
const steer = (text: string, id: string): WireRecord =>
  rec('turn.steer', { input: [{ type: 'text', text }], origin: { kind: 'user' }, messageId: id });
const appendSteer = (text: string, id: string): WireRecord =>
  rec('context.append_message', { message: { role: 'user', id, origin: { kind: 'user' }, content: [{ type: 'text', text }], toolCalls: [] } });

function contextTexts(records: readonly WireRecord[]): string[] {
  return (restore1x(records).input.messages ?? []).map((message) => {
    const text = message.content.map((p) => (p.type === 'text' ? p.text : '')).join('');
    return `${message.role}:${text}`;
  });
}

function frameSummary(records: readonly WireRecord[]): Array<Record<string, unknown>> {
  return decode1xRecords(records).frames.map(({ event }) => {
    const e = event as unknown as Record<string, unknown>;
    const outcome = e['outcome'] as { type?: string } | undefined;
    return {
      type: event.type,
      ...(typeof e['turnId'] === 'number' ? { turnId: e['turnId'] } : {}),
      ...(event.type === 'step.ended' ? { step: e['step'] } : {}),
      ...(event.type === 'turn.ended' ? { reason: outcome?.type } : {}),
    };
  });
}

describe('legacy steer normalization ordering invariants', () => {
  it('seals the in-flight partial reply into the original turn before opening the steered turn, with step-1 attribution on both', () => {
    const records = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      steer('shorter', 'm_steer'),
      part('s1', 1, 'half answer'),
      end('s1', 1, { requestId: 'req_first', usage: { inputOther: 10, output: 3, inputCacheRead: 0, inputCacheCreation: 0 } }),
      appendSteer('shorter', 'm_steer'),
      begin('s2', 2),
      part('s2', 2, 'short reply'),
      end('s2', 2, { requestId: 'req_second', usage: { inputOther: 12, output: 4, inputCacheRead: 0, inputCacheCreation: 0 } }),
      rec('turn.ended', { turnId: 1, reason: 'completed', promptIds: ['p1'] }),
    ];
    const decoded = decode1xRecords(records);
    expect(contextTexts(records)).toEqual([
      'user:start',
      'assistant:half answer',
      'user:shorter',
      'assistant:short reply',
    ]);
    const llmSettlements = decoded.frames
      .filter((f) => f.event.type === 'llm.ended')
      .map((f) => {
        const e = f.event as Extract<LoopEmitted, { type: 'llm.ended' }>;
        return { turnId: e.turnId, step: e.step, requestId: (e.outcome as { requestId?: string }).requestId };
      });
    expect(llmSettlements).toEqual([
      { turnId: 1, step: 1, requestId: 'req_first' },
      { turnId: 2, step: 1, requestId: 'req_second' },
    ]);
    expect(frameSummary(records).filter((f) => f['type'] === 'step.ended' || f['type'] === 'turn.ended')).toEqual([
      { type: 'step.ended', turnId: 1, step: 1 },
      { type: 'turn.ended', turnId: 1, reason: 'done' },
      { type: 'step.ended', turnId: 2, step: 1 },
      { type: 'turn.ended', turnId: 2, reason: 'done' },
    ]);
  });

  it('deduplicates a physical turn.ended(1) written between step.end and the steered append instead of closing turn 2 early', () => {
    const records = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      steer('shorter', 'm_steer'),
      part('s1', 1, 'half answer'),
      end('s1', 1),
      rec('turn.ended', { turnId: 1, reason: 'completed' }),
      appendSteer('shorter', 'm_steer'),
      begin('s2', 2),
      part('s2', 2, 'short reply'),
      end('s2', 2),
      rec('turn.ended', { turnId: 1, reason: 'completed' }),
    ];
    const ends = frameSummary(records).filter((f) => f['type'] === 'turn.ended');
    expect(ends).toEqual([
      { type: 'turn.ended', turnId: 1, reason: 'done' },
      { type: 'turn.ended', turnId: 2, reason: 'done' },
    ]);
    expect(contextTexts(records)).toEqual([
      'user:start',
      'assistant:half answer',
      'user:shorter',
      'assistant:short reply',
    ]);
  });

  it('does not defer a steer that arrives between steps with no open physical step.begin', () => {
    const betweenSteps: WireRecord[] = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      part('s1', 1, 'first part'),
      end('s1', 1),
      steer('shorter', 'm_steer'),
      appendSteer('shorter', 'm_steer'),
    ];
    const normalized = normalizeLegacyTurnSteerRecords(betweenSteps);
    const steerPromptIndex = normalized.findIndex((r) => r.type === 'turn.prompt' && r['trigger'] === 'notify');
    const steerEndIndex = normalized.findIndex((r) => r.type === 'turn.ended');
    expect(steerEndIndex).toBeLessThan(steerPromptIndex);
    expect(normalized[steerPromptIndex]).toMatchObject({ type: 'turn.prompt', trigger: 'notify', turnId: 2 });
  });

  it('flushes a pending steer before EOF without step.end so partial content is sealed into context', () => {
    const records = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      steer('shorter', 'm_steer'),
      part('s1', 1, 'half before crash'),
    ];
    expect(contextTexts(records)).toEqual(['user:start', 'assistant:half before crash']);
  });

  it.each(['context.apply_compaction', 'context.clear'] as const)('flushes a pending steer before %s so partial content cannot leak past the boundary', (boundary) => {
    const barrier = boundary === 'context.clear'
      ? rec('context.clear', {})
      : rec('context.apply_compaction', { summary: 'summary', compactedCount: 2, tokensBefore: 10 });
    const records = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      steer('shorter', 'm_steer'),
      part('s1', 1, 'half before barrier'),
      barrier,
      appendSteer('shorter', 'm_steer'),
    ];
    const decoded = decode1xRecords(records);
    const barrierSeq = decoded.frames.find((f) => f.event.type === 'compaction.completed' || f.event.type === 'context.settled')?.seq;
    const halfSeq = decoded.frames.find((f) => f.event.type === 'message.appended' && JSON.stringify(f.event).includes('half before barrier'))?.seq;
    expect(halfSeq).toBeDefined();
    expect(barrierSeq).toBeDefined();
    expect(halfSeq!).toBeLessThan(barrierSeq!);
  });

  it('merges two steers in the same open step into one steered turn without an empty intermediate turn', () => {
    const records = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      steer('first steer', 'm_a'),
      steer('second steer', 'm_b'),
      part('s1', 1, 'half answer'),
      end('s1', 1),
      appendSteer('first steer', 'm_a'),
      appendSteer('second steer', 'm_b'),
      begin('s2', 2),
      part('s2', 2, 'final reply'),
      end('s2', 2),
      rec('turn.ended', { turnId: 1, reason: 'completed' }),
    ];
    expect(contextTexts(records)).toEqual([
      'user:start',
      'assistant:half answer',
      'user:first steer',
      'user:second steer',
      'assistant:final reply',
    ]);
    expect(frameSummary(records).filter((f) => f['type'] === 'turn.ended')).toEqual([
      { type: 'turn.ended', turnId: 1, reason: 'done' },
      { type: 'turn.ended', turnId: 2, reason: 'done' },
    ]);
    const steps = frameSummary(records).filter((f) => f['type'] === 'step.ended');
    expect(steps).toEqual([
      { type: 'step.ended', turnId: 1, step: 1 },
      { type: 'step.ended', turnId: 2, step: 1 },
    ]);
  });

  it('merges a second steer written after step.end but before the first steered append into the same turn', () => {
    const records = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      steer('first steer', 'm_a'),
      part('s1', 1, 'half answer'),
      end('s1', 1),
      steer('second steer', 'm_b'),
      appendSteer('first steer', 'm_a'),
      appendSteer('second steer', 'm_b'),
      begin('s2', 2),
      part('s2', 2, 'final reply'),
      end('s2', 2),
      rec('turn.ended', { turnId: 1, reason: 'completed' }),
    ];
    expect(frameSummary(records).filter((f) => f['type'] === 'turn.ended')).toEqual([
      { type: 'turn.ended', turnId: 1, reason: 'done' },
      { type: 'turn.ended', turnId: 2, reason: 'done' },
    ]);
  });

  it.each(['cancelled', 'blocked', 'failed'] as const)('keeps a physical %s turn end that arrives before the steered step starts instead of reporting a crash', (reason) => {
    const records = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      steer('shorter', 'm_steer'),
      part('s1', 1, 'half answer'),
      end('s1', 1),
      appendSteer('shorter', 'm_steer'),
      rec('turn.ended', { turnId: 1, reason }),
    ];
    expect(frameSummary(records).filter((f) => f['type'] === 'turn.ended')).toEqual([
      { type: 'turn.ended', turnId: 1, reason: 'done' },
      { type: 'turn.ended', turnId: 2, reason: reason === 'cancelled' ? 'aborted' : reason === 'blocked' ? 'failed' : reason },
    ]);
  });

  it('closes a merged post-step-end steer as done and settles both promptIds when no steered step begins', () => {
    const records = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      steer('first steer', 'm_a'),
      part('s1', 1, 'half answer'),
      end('s1', 1),
      steer('second steer', 'm_b'),
      appendSteer('first steer', 'm_a'),
      appendSteer('second steer', 'm_b'),
      rec('turn.ended', { turnId: 1, reason: 'completed' }),
    ];
    const decoded = decode1xRecords(records);
    expect(frameSummary(records).filter((f) => f['type'] === 'turn.ended')).toEqual([
      { type: 'turn.ended', turnId: 1, reason: 'done' },
      { type: 'turn.ended', turnId: 2, reason: 'done' },
    ]);
    const startedIds = decoded.frames
      .filter((f) => f.event.type === 'turn.started' && f.event.turnId === 2)
      .map((f) => (f.event as { promptIds: readonly string[] }).promptIds);
    expect(startedIds).toEqual([['m_a', 'm_b']]);
    const completed = decoded.frames
      .filter((f) => f.event.type === 'prompt.completed')
      .map((f) => [(f.event as { promptId: string }).promptId, (f.event as { reason: string }).reason]);
    expect(completed).toEqual([
      ['p1', 'completed'],
      ['m_a', 'completed'],
      ['m_b', 'completed'],
    ]);
  });

  it('closes same-step merged steers as done without a steered step and aborts both promptIds when cancelled', () => {
    const base = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      steer('first steer', 'm_a'),
      steer('second steer', 'm_b'),
      part('s1', 1, 'half answer'),
      end('s1', 1),
      appendSteer('first steer', 'm_a'),
      appendSteer('second steer', 'm_b'),
    ];
    expect(frameSummary([...base, rec('turn.ended', { turnId: 1, reason: 'completed' })]).filter((f) => f['type'] === 'turn.ended')).toEqual([
      { type: 'turn.ended', turnId: 1, reason: 'done' },
      { type: 'turn.ended', turnId: 2, reason: 'done' },
    ]);
    const aborted = decode1xRecords([...base, rec('turn.ended', { turnId: 1, reason: 'cancelled' })]).frames
      .filter((f) => f.event.type === 'prompt.aborted')
      .map((f) => (f.event as { promptId: string }).promptId);
    expect(aborted).toEqual(['m_a', 'm_b']);
  });

  it('still suppresses a duplicate physical turn.ended that omits reason before the steered step starts', () => {
    const records = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      steer('shorter', 'm_steer'),
      part('s1', 1, 'half answer'),
      end('s1', 1),
      rec('turn.ended', { turnId: 1 }),
      appendSteer('shorter', 'm_steer'),
      begin('s2', 2),
      part('s2', 2, 'short reply'),
      end('s2', 2),
      rec('turn.ended', { turnId: 1, reason: 'completed' }),
    ];
    expect(frameSummary(records).filter((f) => f['type'] === 'turn.ended')).toEqual([
      { type: 'turn.ended', turnId: 1, reason: 'done' },
      { type: 'turn.ended', turnId: 2, reason: 'done' },
    ]);
  });

  it('keeps an unfinished tool.call inside the original turn when steered before step.end', () => {
    const records = [
      ...prompt(1, 'p1', 'start'),
      begin('s1', 1),
      rec('context.append_loop_event', { event: { type: 'tool.call', stepUuid: 's1', turnId: '1', step: 1, toolCallId: 'tc1', callIndex: 0, name: 'Bash', args: { command: 'true' } } }),
      steer('shorter', 'm_steer'),
      end('s1', 1, { finishReason: 'interrupted' }),
      appendSteer('shorter', 'm_steer'),
    ];
    const toolEnd = decode1xRecords(records).frames.find((f) => f.event.type === 'tool.ended')?.event as Extract<LoopEmitted, { type: 'tool.ended' }>;
    expect(toolEnd).toMatchObject({ turnId: 1, step: 1, toolCallId: 'tc1', outcome: { isError: true } });
  });
});
