import { describe, expect, it } from 'bun:test';

import {
  applySpecVerificationRound,
  createSpecLedger,
  ledgerIsComplete,
  parseSpecLedger,
  serializeSpecLedger,
  type SpecVerificationItem,
} from '#/features/spec/specLedger';
import {
  ledgerPendingTaskIds,
  ledgerRequirementCoverage,
  ledgerTaskStatuses,
} from '#/features/spec/specLedgerProjection';

function ledger() {
  return createSpecLedger({
    specId: 'spec-a',
    revisionSha256: 'sha-a',
    taskIds: ['T1', 'T2'],
    requirements: [{ id: 'R1', taskIds: ['T1', 'T2'] }],
  });
}

function item(taskId: string, overrides: Partial<SpecVerificationItem> = {}): SpecVerificationItem {
  return { taskId, ok: true, command: 'bun test', exitCode: 0, fileLine: 'a.ts:1', ...overrides };
}

describe('spec ledger', () => {
  it('creates PENDING tasks and round-trips through JSON', () => {
    const created = ledger();
    expect(created.tasks.map((task) => task.status)).toEqual(['PENDING', 'PENDING']);
    expect(parseSpecLedger(serializeSpecLedger(created))).toEqual(created);
    expect(parseSpecLedger('{"version":1}')).toBeNull();
  });

  it('writes DONE from structured evidence and completes only when every task is DONE', () => {
    const first = applySpecVerificationRound(ledger(), {
      round: 1,
      blob: 'spec/spec-a/verify/v1.md',
      items: [item('T1')],
    });
    expect(first.errors).toEqual([]);
    expect(first.ledger.tasks[0]?.status).toBe('DONE');
    expect(first.ledger.tasks[0]?.evidence[0]).toMatchObject({
      round: 1,
      blob: 'spec/spec-a/verify/v1.md',
      section: 'T1',
      command: 'bun test',
      fileLine: 'a.ts:1',
    });
    expect(ledgerIsComplete(first.ledger)).toBe(false);

    const second = applySpecVerificationRound(first.ledger, {
      round: 2,
      blob: 'spec/spec-a/verify/v2.md',
      items: [item('T2')],
    });
    expect(second.errors).toEqual([]);
    expect(ledgerIsComplete(second.ledger)).toBe(true);
  });

  it('rejects DONE without structured evidence and leaves the task PENDING', () => {
    const result = applySpecVerificationRound(ledger(), {
      round: 1,
      blob: 'spec/spec-a/verify/v1.md',
      items: [{ taskId: 'T1', ok: true }],
    });
    expect(result.errors).toEqual(['T1: DONE requires command, exitCode 0, and fileLine']);
    expect(result.ledger.tasks[0]?.status).toBe('PENDING');
    expect(result.ledger.tasks[0]?.attempts).toBe(1);
    expect(result.ledger.tasks[0]?.evidence).toEqual([]);
  });

  it('reverts an affected DONE task when a later round fails', () => {
    const done = applySpecVerificationRound(ledger(), {
      round: 1,
      blob: 'spec/spec-a/verify/v1.md',
      items: [item('T1')],
    }).ledger;
    const failed = applySpecVerificationRound(done, {
      round: 2,
      blob: 'spec/spec-a/verify/v2.md',
      items: [item('T1', { ok: false })],
    });
    expect(failed.ledger.tasks[0]?.status).toBe('PENDING');
    expect(failed.ledger.tasks[0]?.attempts).toBe(1);
    expect(failed.ledger.tasks[0]?.evidence).toHaveLength(1);
  });

  it('rejects unknown and duplicate task ids without changing state', () => {
    const unknown = applySpecVerificationRound(ledger(), {
      round: 1,
      blob: 'spec/spec-a/verify/v1.md',
      items: [item('T9')],
    });
    expect(unknown.errors).toEqual(['T9: unknown task id']);
    expect(unknown.ledger.tasks.map((task) => task.status)).toEqual(['PENDING', 'PENDING']);

    const duplicate = applySpecVerificationRound(ledger(), {
      round: 1,
      blob: 'spec/spec-a/verify/v1.md',
      items: [item('T1'), item('T1')],
    });
    expect(duplicate.errors).toEqual(['T1: duplicate item in round 1']);
  });

  it('projects statuses, pending ids and requirement coverage', () => {
    const oneDone = applySpecVerificationRound(ledger(), {
      round: 1,
      blob: 'spec/spec-a/verify/v1.md',
      items: [item('T1')],
    }).ledger;
    expect(ledgerTaskStatuses(oneDone)).toEqual({ T1: 'DONE', T2: 'PENDING' });
    expect(ledgerPendingTaskIds(oneDone)).toEqual(['T2']);
    expect(ledgerRequirementCoverage(oneDone)).toEqual([
      { id: 'R1', taskIds: ['T1', 'T2'], done: false },
    ]);
  });
});
