import { expect, it } from 'vitest';

import type { LoopRecordedEvent } from '#/agent/contextMemory/loopEventFold';
import { restoreLoopJournal } from '#/agent/loop/journal';
import type { WireRecord } from '#/wire/record';

const loop = (event: LoopRecordedEvent): WireRecord => ({ type: 'context.append_loop_event', event });
const user = (text: string): WireRecord => ({
  type: 'context.append_message', message: { role: 'user', content: [{ type: 'text', text }] },
});
const call = (id: string, callIndex: number) => loop({
  type: 'tool.call', stepUuid: 's', toolCallId: id, callIndex, name: 'Read', args: { path: id },
});
const compact = {
  type: 'context.apply_compaction', compactedCount: 1, summary: 'Previous task.',
  keptUserMessageCount: 1, protectedTailStart: 1, tokensBefore: 2000, tokensAfter: 300,
};
const start = [user('First task.'), loop({ type: 'step.begin', uuid: 's' }), call('a', 0)];

it.each([false, true])('keeps parallel tool results in call order, with follow-up messages: %s', (followUp) => {
  const corrections = followUp ? [user('First correction.'), user('Second correction.')] : [];
  const records = [
    ...start, call('b', 1),
    loop({ type: 'tool.result', toolCallId: 'b', result: { output: 'second result' } }),
    ...corrections, compact,
  ];
  const snapshot = structuredClone(records);
  const messages = restoreLoopJournal(records).input.messages!;
  expect(messages.filter(m => m.role === 'tool')).toMatchObject([
    { toolCallId: 'a', attributes: { isError: true } },
    { toolCallId: 'b', content: [{ type: 'text', text: 'second result' }] },
  ]);
  const afterTools = messages.slice(messages.findLastIndex(m => m.role === 'tool') + 1);
  expect(afterTools).toMatchObject(followUp
    ? corrections.map(row => row['message'])
    : [{ attributes: { origin: { kind: 'injection', variant: 'compaction_continuation' } } }]);
  expect(records).toEqual(snapshot);
});

it('uses the recorded tool reply exactly once when replaying an older compaction tail', () => {
  const tool = { role: 'tool', toolCallId: 'a', content: [{ type: 'text', text: 'recorded reply' }] };
  const records = [
    ...start, { type: 'context.append_message', message: tool }, user('Keep this.'),
    { type: 'context.apply_compaction', compactedCount: 1, summary: 'Earlier work.' },
  ];
  const messages = restoreLoopJournal(records).input.messages!;
  expect(messages.filter(m => m.role === 'tool')).toMatchObject([tool]);
  expect(messages.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'Keep this.' }] });
});
