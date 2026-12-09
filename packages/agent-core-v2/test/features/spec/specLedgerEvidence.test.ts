import { describe, expect, it } from 'bun:test';

import {
  applySpecVerificationRound,
  createSpecLedger,
  hasStructuredEvidence,
  type SpecVerificationItem,
} from '#/features/spec/specLedger';

function item(overrides: Partial<SpecVerificationItem> = {}): SpecVerificationItem {
  return {
    taskId: 'T1',
    ok: true,
    command: 'bun test',
    exitCode: 0,
    fileLine: 'a.ts:1',
    ...overrides,
  };
}

describe('spec ledger structured evidence', () => {
  it('accepts only a successful command with a file line', () => {
    expect(hasStructuredEvidence(item())).toBe(true);
    expect(hasStructuredEvidence(item({ exitCode: 1 }))).toBe(false);
    expect(hasStructuredEvidence(item({ command: '  ' }))).toBe(false);
    expect(hasStructuredEvidence(item({ fileLine: ' ' }))).toBe(false);
    expect(hasStructuredEvidence(item({ ok: false }))).toBe(false);
  });

  it('records the round, blob, section and command on every DONE entry', () => {
    const ledger = createSpecLedger({
      specId: 'spec-a',
      revisionSha256: 'sha-a',
      taskIds: ['T1'],
    });
    const result = applySpecVerificationRound(ledger, {
      round: 3,
      blob: 'spec/spec-a/verify/v3.md',
      items: [item({ command: 'bun test test/a.test.ts', exitCode: 0, fileLine: 'src/a.ts:42' })],
    });
    expect(result.errors).toEqual([]);
    expect(result.ledger.tasks[0]?.evidence).toEqual([
      {
        round: 3,
        blob: 'spec/spec-a/verify/v3.md',
        section: 'T1',
        command: 'bun test test/a.test.ts',
        exitCode: 0,
        fileLine: 'src/a.ts:42',
      },
    ]);
  });

  it('keeps one evidence entry per successful round', () => {
    const ledger = createSpecLedger({
      specId: 'spec-a',
      revisionSha256: 'sha-a',
      taskIds: ['T1'],
    });
    const first = applySpecVerificationRound(ledger, {
      round: 1,
      blob: 'spec/spec-a/verify/v1.md',
      items: [item()],
    }).ledger;
    const second = applySpecVerificationRound(first, {
      round: 2,
      blob: 'spec/spec-a/verify/v2.md',
      items: [item()],
    }).ledger;
    expect(second.tasks[0]?.evidence.map((entry) => entry.round)).toEqual([1, 2]);
  });
});
