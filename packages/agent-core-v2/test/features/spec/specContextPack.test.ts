import { describe, expect, it } from 'bun:test';

import { buildSpecTaskCard } from '#/features/spec/specContextPack';
import { parseSpecTaskGraph } from '#/features/spec/run/specTaskGraph';

const TASKS = [
  '### T2.4',
  '- Covers: R6',
  '- Verify: bun test test/features/spec/specContextPack.test.ts',
  '- Pass: the card contains every required field',
  '- Evidence: test output',
  '- Report: verification.md § T2.4',
  '- Target-Files: src/features/spec/specContextPack.ts',
  '- Target-Tests: test/features/spec/specContextPack.test.ts',
  '- Test-Command: bun test test/features/spec/specContextPack.test.ts',
  '- Data-Flow: task -> card -> worker',
  '- Target-Symbol: buildSpecTaskCard',
  '- State-Transitions: PENDING -> DONE',
  '- Edge-Cases: missing conventions, last verdict',
  '- Depends: T2.1',
  '',
  '### T9.9',
  '- Covers: R99',
  '- Verify: bun test test/none.test.ts',
  '- Pass: not part of this card',
  '- Evidence: none',
  '- Report: none',
].join('\n');

describe('spec context pack', () => {
  it('contains every required task field and the shared contracts', () => {
    const graph = parseSpecTaskGraph(TASKS, { ledgerV1: true });
    const card = buildSpecTaskCard({
      task: graph.nodes[0]!,
      conventions: 'Use focused changes.',
      contracts: 'interface A { run(): void }',
    });
    for (const field of [
      'Covers: R6',
      'Verify:',
      'Pass:',
      'Evidence:',
      'Report:',
      'Target-Files:',
      'Target-Tests:',
      'Test-Command:',
      'Data-Flow: task -> card -> worker',
      'Target-Symbol: buildSpecTaskCard',
      'State-Transitions: PENDING -> DONE',
      'Edge-Cases:',
      'Depends: T2.1',
      '## Shared contracts',
      '## Conventions',
    ]) {
      expect(card).toContain(field);
    }
  });

  it('excludes the backlog and other tasks from the card', () => {
    const graph = parseSpecTaskGraph(TASKS, { ledgerV1: true });
    const card = buildSpecTaskCard({ task: graph.nodes[0]! });
    expect(card).not.toContain('T9.9');
    expect(card).not.toContain('not part of this card');
  });

  it('appends the last failed verdict only when it failed', () => {
    const graph = parseSpecTaskGraph(TASKS, { ledgerV1: true });
    const failed = buildSpecTaskCard({
      task: graph.nodes[0]!,
      lastVerdict: { ok: false, reason: 'missing evidence', missing: ['T2.4 evidence'] },
    });
    expect(failed).toContain('## Last verdict');
    expect(failed).toContain('missing evidence');
    expect(failed).toContain('T2.4 evidence');
    const passed = buildSpecTaskCard({
      task: graph.nodes[0]!,
      lastVerdict: { ok: true, reason: 'ok', missing: [] },
    });
    expect(passed).not.toContain('## Last verdict');
  });
});
