import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { renderHeadline } from '../src/components/wire/WireHeadline';

describe('cron execution wire renderers', () => {
  it.each([
    {
      name: 'a manually queued execution',
      record: { type: 'cron.execution_queued', executionId: 'execution-1', taskId: 'task-1', promptId: 'prompt-1', idempotencyKey: 'manual-1', requestedAt: 1000, trigger: 'manual' },
      expected: ['execution-1', 'task-1', 'manual'],
    },
    {
      name: 'a scheduled execution',
      record: { type: 'cron.execution_queued', executionId: 'execution-1', taskId: 'task-1', promptId: 'prompt-1', idempotencyKey: 'scheduled-1', requestedAt: 1000, trigger: 'scheduled', scheduledAt: 1000, occurrenceEnd: 1000, coalescedCount: 1 },
      expected: ['execution-1', 'task-1', 'scheduled'],
    },
    {
      name: 'an execution starting handoff to its conversation',
      record: { type: 'cron.execution_handing_off', executionId: 'execution-1', handedOffAt: 1000 },
      expected: ['execution-1', 'handoff started'],
    },
    {
      name: 'an execution waiting for approval',
      record: { type: 'cron.execution_observed', executionId: 'execution-1', state: 'waiting_approval' },
      expected: ['execution-1', 'waiting_approval'],
    },
    {
      name: 'a completed execution',
      record: { type: 'cron.execution_finished', executionId: 'execution-1', state: 'finished', finishedAt: 2000 },
      expected: ['execution-1', 'finished'],
    },
    {
      name: 'a failed execution with its cause',
      record: { type: 'cron.execution_finished', executionId: 'execution-1', state: 'failed', finishedAt: 2000, failureKind: 'permission', error: 'Approval was denied.' },
      expected: ['execution-1', 'failed', 'permission', 'Approval was denied.'],
    },
  ] as const)('renders $name in the wire log', ({ record, expected }) => {
    const markup = renderToStaticMarkup(renderHeadline(record).main);
    for (const text of expected) expect(markup).toContain(text);
  });
});
