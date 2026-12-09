import { describe, expect, it } from 'bun:test';

import { auditReferenceMatrix, mergeReferenceAudit } from '#/features/spec/specAudit';
import type { SpecReferenceMatrix } from '#/features/spec/specReferenceMatrix';

const TASKS = [
  '### T1',
  '- Covers: R1',
  '- Verify: bun test test/a.test.ts',
  '- Pass: assertions pass',
  '- Evidence: test/a.test.ts',
  '- Report: § T2.7',
].join('\n');

const MATRIX: SpecReferenceMatrix = {
  version: 1,
  entities: ['Account'],
  lifecycles: ['create'],
  exceptions: ['empty'],
  cells: [
    { entity: 'Account', lifecycle: 'create', exception: 'empty', taskIds: ['T1'], covered: true },
    { entity: 'Account', lifecycle: 'create', exception: 'invalid', taskIds: [], covered: false },
  ],
};

describe('spec audit', () => {
  it('finds an uncovered reference cell', () => {
    const result = auditReferenceMatrix(MATRIX, TASKS);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.message).toContain('Account/create/invalid is marked uncovered');
    expect(result.report).toContain('## Reference audit');
    expect(result.report).toContain('[blocking]');
  });

  it('passes a fully covered matrix', () => {
    const result = auditReferenceMatrix({ ...MATRIX, cells: [MATRIX.cells[0]!] }, TASKS);
    expect(result.findings).toEqual([]);
    expect(result.report).toContain('All reference cells are covered');
  });

  it('merges the audit into preflight without double-writing', () => {
    const preflight = '# Preflight\n\n- existing finding';
    const audit = '## Reference audit\n\n- [blocking] missing';
    const merged = mergeReferenceAudit(preflight, audit);
    expect(merged).toContain('# Preflight');
    expect(merged).toContain('existing finding');
    expect(merged).toContain('## Reference audit');
    expect(mergeReferenceAudit(merged, audit)).toBe(merged);
  });
});
