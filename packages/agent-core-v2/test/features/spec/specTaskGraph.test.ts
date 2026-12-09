import { describe, expect, it } from 'bun:test';

import { buildSpecRunPrompt } from '#/features/spec/run/specRunPrompt';
import { parseSpecTaskGraph } from '#/features/spec/run/specTaskGraph';

function task(id: string, depends: string[] = [], extra = ''): string {
  return [
    `### ${id}`,
    '- Covers: R1',
    '- Verify: bun test test/a.test.ts',
    '- Pass: the assertions pass',
    '- Evidence: test/a.test.ts',
    '- Report: § T2.2',
    '- Target-Files: src/a.ts',
    '- Target-Tests: test/a.test.ts',
    '- Test-Command: bun test test/a.test.ts',
    '- Data-Flow: input -> output',
    '- Target-Symbol: a',
    '- State-Transitions: PENDING -> DONE',
    '- Edge-Cases: empty input, invalid input',
    `- Depends: ${depends.length === 0 ? 'none' : depends.join(', ')}`,
    extra,
  ].join('\n');
}

describe('spec task graph', () => {
  it('parses ledger-v1 fields, returns topological order and batches of at most four', () => {
    const graph = parseSpecTaskGraph(
      [
        task('T1'),
        task('T2', ['T1']),
        task('T3'),
        task('T4'),
        task('T5'),
      ].join('\n\n'),
      { ledgerV1: true },
    );
    expect(graph.errors).toEqual([]);
    expect(graph.order).toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);
    expect(graph.batches).toEqual([['T1', 'T3', 'T4', 'T5'], ['T2']]);
    expect(graph.nodes[0]).toMatchObject({
      id: 'T1',
      targetFiles: ['src/a.ts'],
      targetTests: ['test/a.test.ts'],
      testCommand: 'bun test test/a.test.ts',
      dataFlow: ['input -> output'],
      edgeCases: ['empty input', 'invalid input'],
    });
  });

  it('rejects dependency cycles and leaves no usable order', () => {
    const graph = parseSpecTaskGraph([task('T1', ['T2']), task('T2', ['T1'])].join('\n\n'), {
      ledgerV1: true,
    });
    expect(graph.order).toEqual([]);
    expect(graph.errors.some((error) => error.includes('Depends cycle detected'))).toBe(true);
  });

  it('fails missing ledger-v1 fields but leaves legacy tasks unchanged', () => {
    const legacy = [
      '### T1',
      '- Covers: R1',
      '- Verify: bun test test/a.test.ts',
      '- Pass: the assertions pass',
      '- Evidence: test/a.test.ts',
      '- Report: § T2.2',
    ].join('\n');
    expect(parseSpecTaskGraph(legacy).errors).toEqual([]);
    const ledger = parseSpecTaskGraph(legacy, { ledgerV1: true });
    expect(ledger.errors).toContain('T1: missing or empty Target-Files:');
    expect(ledger.errors).toContain('T1: missing or empty Test-Command:');
    expect(ledger.errors).toContain('T1: Edge-Cases: needs at least two items');
  });

  it('rejects an unknown dependency', () => {
    const graph = parseSpecTaskGraph(task('T1', ['T9']), { ledgerV1: true });
    expect(graph.errors).toContain('T1: Depends: references unknown T9');
  });

  it('puts the current batch into the run prompt', () => {
    const prompt = buildSpecRunPrompt({
      dir: '/repo/specs/a',
      round: 1,
      batch: ['T2.1', 'T2.2'],
      batchIndex: 0,
    });
    expect(prompt).toContain('Implementation batch 1: T2.1, T2.2');
  });
});
