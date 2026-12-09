import { describe, expect, it } from 'bun:test';

import {
  recoverSpecLedger,
  type SpecVerificationItem,
} from '#/features/spec/specLedger';

function item(taskId: string, overrides: Partial<SpecVerificationItem> = {}): SpecVerificationItem {
  return { taskId, ok: true, command: 'bun test', exitCode: 0, fileLine: 'a.ts:1', ...overrides };
}

describe('spec ledger recovery', () => {
  it('marks every task UNKNOWN and blocks when no ledger or verification exists', () => {
    const recovered = recoverSpecLedger({
      specId: 'spec-a',
      revisionSha256: 'sha-a',
      taskIds: ['T1', 'T2'],
    });
    expect(recovered.blocked).toBe(true);
    expect(recovered.reason).toBe('ledger_missing');
    expect(recovered.ledger.tasks.map((task) => task.status)).toEqual(['UNKNOWN', 'UNKNOWN']);
    expect(recovered.ledger.tasks.every((task) => task.status !== 'PENDING')).toBe(true);
  });

  it('rebuilds DONE from the latest structured verification and leaves the rest UNKNOWN', () => {
    const recovered = recoverSpecLedger({
      specId: 'spec-a',
      revisionSha256: 'sha-a',
      taskIds: ['T1', 'T2', 'T3'],
      latestVerification: {
        round: 2,
        blob: 'spec/spec-a/verify/v2.md',
        items: [item('T1'), item('T2', { ok: false }), item('T9')],
      },
    });
    expect(recovered.reason).toBe('ledger_corrupt');
    expect(recovered.ledger.tasks.map((task) => task.status)).toEqual(['DONE', 'UNKNOWN', 'UNKNOWN']);
    expect(recovered.ledger.tasks[0]?.evidence[0]).toMatchObject({
      round: 2,
      blob: 'spec/spec-a/verify/v2.md',
      section: 'T1',
    });
    expect(recovered.ledger.tasks.every((task) => task.status !== 'PENDING')).toBe(true);
  });

  it('does not resurrect PENDING when the latest verification is missing', () => {
    const recovered = recoverSpecLedger({
      specId: 'spec-a',
      revisionSha256: 'sha-a',
      taskIds: ['T1'],
      latestVerification: null,
    });
    expect(recovered.ledger.tasks[0]?.status).toBe('UNKNOWN');
    expect(recovered.reason).toBe('ledger_missing');
  });

  it('drops items without structured evidence instead of inventing DONE', () => {
    const recovered = recoverSpecLedger({
      specId: 'spec-a',
      revisionSha256: 'sha-a',
      taskIds: ['T1', 'T2'],
      latestVerification: {
        round: 1,
        blob: 'spec/spec-a/verify/v1.md',
        items: [item('T1', { command: undefined }), item('T2', { exitCode: 1 })],
      },
    });
    expect(recovered.ledger.tasks.map((task) => task.status)).toEqual(['UNKNOWN', 'UNKNOWN']);
  });
});
