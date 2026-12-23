import { expect, it } from 'vitest';

import { foldWireRecords } from '#/agent/replayBuilder/fold';

it('restores a no-argument plan exit from a 2.7.2 session as an object without changing adjacent tools', () => {
  const { replay } = foldWireRecords([
    { type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.0', created_at: 0 },
    { type: 'context.append_loop_event', time: 1, event: { type: 'step.begin', uuid: 'plan' } },
    {
      type: 'context.append_loop_event',
      time: 2,
      event: { type: 'tool.call', stepUuid: 'plan', toolCallId: 'exit', name: 'ExitPlanMode', args: '' },
    },
    { type: 'context.append_loop_event', time: 3, event: { type: 'step.end', uuid: 'plan' } },
    { type: 'context.append_loop_event', time: 4, event: { type: 'step.begin', uuid: 'check' } },
    {
      type: 'context.append_loop_event',
      time: 5,
      event: { type: 'tool.call', stepUuid: 'check', toolCallId: 'read', name: 'Read', args: { path: 'checks.txt' } },
    },
    { type: 'context.append_loop_event', time: 6, event: { type: 'step.end', uuid: 'check' } },
  ]);
  const calls = replay.flatMap((entry) =>
    entry.type === 'message' && entry.message.role === 'assistant' ? entry.message.toolCalls : [],
  );
  expect(calls.map(({ name, arguments: args }) => [name, args])).toEqual([
    ['ExitPlanMode', '{}'],
    ['Read', '{"path":"checks.txt"}'],
  ]);
});
