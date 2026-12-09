import { describe, expect, it } from 'bun:test';

import { validateSpecAcceptance } from '#/features/spec/run/specAcceptanceLint';

const FIELDS = [
  '- Covers: R1',
  '- Verify: bun test test/a.test.ts',
  '- Pass: the assertions pass',
  '- Evidence: test/a.test.ts',
  '- Report: § T2.2',
].join('\n');

describe('spec acceptance lint ledger-v1', () => {
  it('keeps legacy tasks green', () => {
    expect(validateSpecAcceptance(`### T1\n${FIELDS}\n`)).toEqual([]);
  });

  it('reports missing ledger-v1 fields', () => {
    const issues = validateSpecAcceptance(`### T1\n${FIELDS}\n`, undefined, { ledgerV1: true });
    expect(issues.map((issue) => issue.message)).toContain('T1: missing or empty Target-Files:');
    expect(issues.map((issue) => issue.message)).toContain('T1: missing or empty Target-Tests:');
    expect(issues.map((issue) => issue.message)).toContain('T1: missing or empty Test-Command:');
  });

  it('reports a dependency cycle as a task issue', () => {
    const tasks = [
      '### T1',
      FIELDS,
      '- Target-Files: src/a.ts',
      '- Target-Tests: test/a.test.ts',
      '- Test-Command: bun test test/a.test.ts',
      '- Data-Flow: input -> output',
      '- Target-Symbol: a',
      '- State-Transitions: PENDING -> DONE',
      '- Edge-Cases: empty, invalid',
      '- Depends: T2',
      '',
      '### T2',
      FIELDS,
      '- Target-Files: src/b.ts',
      '- Target-Tests: test/b.test.ts',
      '- Test-Command: bun test test/b.test.ts',
      '- Data-Flow: input -> output',
      '- Target-Symbol: b',
      '- State-Transitions: PENDING -> DONE',
      '- Edge-Cases: empty, invalid',
      '- Depends: T1',
    ].join('\n');
    const issues = validateSpecAcceptance(tasks, undefined, { ledgerV1: true });
    expect(issues.some((issue) => issue.message.includes('Depends cycle detected'))).toBe(true);
  });

  it('still reports an uncovered requirement', () => {
    const requirements = '### R1\nOne\n\n### R2\nTwo\n';
    const issues = validateSpecAcceptance(`### T1\n${FIELDS}\n`, requirements);
    expect(issues.some((issue) => issue.message.includes('requirement R2 is not covered'))).toBe(true);
  });
});
