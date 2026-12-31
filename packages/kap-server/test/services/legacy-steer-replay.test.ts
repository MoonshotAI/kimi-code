import { describe, expect, it } from 'vitest';

import { decode1xRecords, type CanonicalReplayFrame } from '@moonshot-ai/agent-core-v2/wire/v1x';
import type { WireRecord } from '@moonshot-ai/agent-core-v2/wire/record';

import {
  createConversationState,
  reduceConversationFrame,
} from '../../src/services/conversation/conversationFold';

let clock = 1_000;
const rec = (type: string, payload: Record<string, unknown>): WireRecord => ({ type, agentId: 'main', ...payload, time: clock++ });
const loop = (event: Record<string, unknown>): WireRecord => rec('context.append_loop_event', { event });

function fold043SteerSequence(): ReturnType<typeof createConversationState> {
  const records: WireRecord[] = [
    rec('turn.prompt', { turnId: 1, promptId: 'p1', trigger: 'normal', origin: { kind: 'user' }, input: [{ type: 'text', text: 'Ask something else instead.' }] }),
    rec('context.append_message', { message: { role: 'user', id: 'p1', origin: { kind: 'user' }, content: [{ type: 'text', text: 'Ask something else instead.' }], toolCalls: [] } }),
    loop({ type: 'step.begin', uuid: 's1', turnId: '1', step: 1 }),
    rec('turn.steer', { input: [{ type: 'text', text: 'Make it shorter.' }], origin: { kind: 'user' } }),
    rec('prompt.steered', { activePromptId: 'p1', promptIds: ['p_steer'], content: [{ type: 'text', text: 'Make it shorter.' }], steeredAt: '2026-12-29T16:45:53.414Z' }),
    loop({ type: 'content.part', uuid: 'part1', stepUuid: 's1', turnId: '1', step: 1, part: { type: 'text', text: 'Here is half of the other answer.' } }),
    loop({ type: 'step.end', uuid: 's1', turnId: '1', step: 1, finishReason: 'end_turn', messageId: 'testkit-2' }),
    rec('context.append_message', { message: { role: 'user', id: 'p_steer', origin: { kind: 'user' }, content: [{ type: 'text', text: 'Make it shorter.' }], toolCalls: [] } }),
    loop({ type: 'step.begin', uuid: 's2', turnId: '1', step: 2 }),
    loop({ type: 'content.part', uuid: 'part2', stepUuid: 's2', turnId: '1', step: 2, part: { type: 'text', text: 'Here is the shorter answer.' } }),
    loop({ type: 'step.end', uuid: 's2', turnId: '1', step: 2, finishReason: 'end_turn', messageId: 'testkit-3' }),
    rec('turn.ended', { turnId: 1, reason: 'completed', durationMs: 57 }),
    rec('prompt.completed', { promptId: 'p1', finishedAt: '2026-12-29T16:45:53.443Z', reason: 'completed' }),
  ];
  const state = createConversationState('main');
  state.recordsTurnEnds = true;
  for (const frame of decode1xRecords(records).frames as readonly CanonicalReplayFrame[]) {
    reduceConversationFrame(state, frame);
  }
  return state;
}

describe('0.43.0 steer-before-step-end KAP replay parity', () => {
  it('groups the half answer in turn 1 and the steered exchange in turn 2 with normalized step 1 numbering', () => {
    const state = fold043SteerSequence();
    expect(state.turns).toHaveLength(2);
    const summary = state.turns.map((turn) => ({
      status: turn.status,
      outcome: turn.outcome,
      items: turn.items
        .filter((item) => item.type === 'user_message' || item.type === 'assistant_message')
        .map((item) => `${item.type}:${item['text']}`),
      steps: turn.steps?.map((step) => step.index),
    }));
    expect(summary).toEqual([
      {
        status: 'ended',
        outcome: 'completed',
        items: [
          'user_message:Ask something else instead.',
          'assistant_message:Here is half of the other answer.',
        ],
        steps: [1],
      },
      {
        status: 'ended',
        outcome: 'completed',
        items: [
          'user_message:Make it shorter.',
          'assistant_message:Here is the shorter answer.',
        ],
        steps: [1],
      },
    ]);
  });
});
