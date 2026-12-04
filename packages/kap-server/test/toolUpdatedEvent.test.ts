import { describe, expect, it } from 'bun:test';

import { agentEventSchema } from '../src/protocol/events-zod';

const base = {
  type: 'tool.updated',
  agentId: 'main',
  turnId: 1,
  toolCallId: 'call_1',
  taskId: 'task_1',
  status: 'running',
  detached: false,
  fields: {},
};

describe('tool.updated protocol event', () => {
  it('accepts the engine payload with a live output chunk', () => {
    const parsed = agentEventSchema.safeParse({ ...base, output: { offset: 12, text: 'hi' } });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toMatchObject({ type: 'tool.updated', output: { offset: 12, text: 'hi' } });
    }
  });

  it('accepts a status update without an output chunk', () => {
    expect(agentEventSchema.safeParse(base).success).toBe(true);
  });

  it('rejects an unknown tool status', () => {
    expect(agentEventSchema.safeParse({ ...base, status: 'paused' }).success).toBe(false);
  });
});
