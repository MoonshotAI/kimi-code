import { describe, expect, it } from 'vitest';

import { createCronExecutionState, foldCronExecution } from '#/features/cron/cronExecutionFold';
import type { WireRecord } from '#/wire/record';

const add = { type: 'cron.add', task: { id: 'task', cron: '* * * * *', prompt: 'hello', createdAt: 1, recurring: false } };
const intent = {
  type: 'cron.execution_queued', taskId: 'task', executionId: 'execution',
  requestedAt: 2, promptId: 'prompt', idempotencyKey: 'occurrence',
};
const queued = { ...intent, trigger: 'scheduled', scheduledAt: 2, occurrenceEnd: 2, coalescedCount: 1 };
const fold = (...records: WireRecord[]) => records.reduce(foldCronExecution, createCronExecutionState());

describe('cron execution history', () => {
  it('keeps a one-shot task after scheduled deletion', () => {
    expect(fold(add, queued, { type: 'cron.delete', ids: ['task'], reason: 'one_shot_fired', endedAt: 3 })
      .tasks.get('task')?.planState).toBe('one_shot_fired');
  });

  it('rejects occurrence fields on manual executions', () => {
    for (const fields of [{ scheduledAt: 2 }, { occurrenceEnd: 2 }, { coalescedCount: 1 }]) {
      expect(() => fold(add, { ...intent, trigger: 'manual', ...fields })).toThrow();
    }
  });

  it('requires the entire covered range and count on scheduled executions', () => {
    for (const field of ['scheduledAt', 'occurrenceEnd', 'coalescedCount'] as const) {
      expect(() => fold(add, { ...queued, [field]: undefined })).toThrow();
    }
  });

  it('deduplicates an occurrence', () => {
    expect(fold(add, queued, { ...queued, executionId: 'duplicate' }).executions.size).toBe(1);
  });

  it('cancels only queued scheduled work in the same deletion', () => {
    const prior = fold(add, queued,
      { ...intent, executionId: 'manual', trigger: 'manual' },
      { ...queued, executionId: 'started', idempotencyKey: 'later' },
      { type: 'cron.execution_handing_off', executionId: 'started', handedOffAt: 3 });
    const next = foldCronExecution(prior, { type: 'cron.delete', ids: ['task'], reason: 'cancelled', endedAt: 4 });
    expect(prior.executions.get('execution')?.state).toBe('queued');
    expect(next.executions.get('execution')).toMatchObject({ state: 'cancelled', finishedAt: 4 });
    expect(next.executions.get('manual')?.state).toBe('queued');
    expect(next.executions.get('started')?.state).toBe('handing_off');
  });

  it('retains legacy cursors without inferring why a task ended', () => {
    const restored = fold(add, { type: 'cron.cursor', id: 'task', lastFiredAt: 2 }, { type: 'cron.delete', ids: ['task'] });
    expect(restored.tasks.get('task')).toMatchObject({ task: { id: 'task', createdAt: 1, lastFiredAt: 2 }, planState: 'legacy_ended' });
    expect(restored.executions.size).toBe(0);
  });

  it('does not inherit executions across fork', () => {
    expect(fold(add, queued, { type: 'forked' }).executions.size).toBe(0);
  });
});
