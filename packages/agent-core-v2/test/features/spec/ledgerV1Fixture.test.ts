import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'bun:test';

import { validateSpecAcceptance } from '#/features/spec/run/specAcceptanceLint';
import { parseSpecTaskGraph } from '#/features/spec/run/specTaskGraph';
import { mergeReferenceAudit, auditReferenceMatrix } from '#/features/spec/specAudit';
import { specExitNeedsApproval, specFormatFromRequirements } from '#/features/spec/specFormat';
import { applySpecVerificationRound, createSpecLedger, ledgerIsComplete } from '#/features/spec/specLedger';
import { parseReferenceMatrix } from '#/features/spec/specReferenceMatrix';
import { parseScopeMatrix } from '#/features/spec/specScopeMatrix';
import { runSpecTestBaseline } from '#/features/spec/specTestBaseline';

const FIXTURES = resolve(process.cwd(), '../../specs/_fixtures');
const good = (name: string): string => readFileSync(resolve(FIXTURES, 'ledger-v1', name), 'utf8');
const bad = (name: string): string => readFileSync(resolve(FIXTURES, 'ledger-v1-bad', name), 'utf8');

describe('ledger-v1 fixture', () => {
  it('parses format, matrix, tasks and audit for the good fixture', () => {
    const requirements = good('requirements.md');
    const tasks = good('tasks.md');
    expect(specFormatFromRequirements(requirements)).toBe('ledger-v1');
    const matrix = parseScopeMatrix(requirements);
    expect(matrix.error).toBeUndefined();
    expect(matrix.matrix?.dimensions).toHaveLength(2);
    const graph = parseSpecTaskGraph(tasks, { ledgerV1: true });
    expect(graph.errors).toEqual([]);
    expect(graph.order).toEqual(['T1']);
    expect(graph.batches).toEqual([['T1']]);
    expect(validateSpecAcceptance(tasks, requirements, { ledgerV1: true })).toEqual([]);
    const reference = parseReferenceMatrix(
      JSON.stringify({
        version: 1,
        entities: ['Account'],
        lifecycles: ['create'],
        exceptions: ['empty'],
        cells: [{ entity: 'Account', lifecycle: 'create', exception: 'empty', taskIds: ['T1'], covered: true }],
      }),
    );
    const audit = auditReferenceMatrix(reference.matrix!, tasks);
    expect(audit.findings).toEqual([]);
    expect(mergeReferenceAudit('# Preflight\n', audit.report)).toContain('## Reference audit');
  });

  it('runs the baseline red and records DONE evidence', async () => {
    const baseline = await runSpecTestBaseline(
      {
        acquireWhenReady: () =>
          Promise.resolve({
            environment: {
              available: true,
              process: {
                run: () => Promise.resolve({ exitCode: 1, stdout: '', stderr: 'red' }),
              },
            },
          }),
      },
      'bun test test/a.test.ts',
    );
    expect(baseline).toMatchObject({ status: 'RED', exitCode: 1 });
    const ledger = createSpecLedger({ specId: 'fixture', revisionSha256: 'sha', taskIds: ['T1'] });
    const applied = applySpecVerificationRound(ledger, {
      round: 1,
      blob: 'spec/fixture/verify/v1.md',
      items: [
        {
          taskId: 'T1',
          ok: true,
          command: 'bun test test/a.test.ts',
          exitCode: 0,
          fileLine: 'src/a.ts:1',
        },
      ],
    });
    expect(applied.errors).toEqual([]);
    expect(ledgerIsComplete(applied.ledger)).toBe(true);
  });

  it('reports the malformed matrix and dependency cycle in the bad fixture', () => {
    expect(parseScopeMatrix(bad('requirements.md')).error).toBe('Scope-Matrix dimensions must not be empty');
    const graph = parseSpecTaskGraph(bad('tasks.md'), { ledgerV1: true });
    expect(graph.errors).toContain('T1: missing or empty Target-Files:');
    expect(graph.errors.some((error) => error.includes('Depends cycle detected'))).toBe(true);
    expect(validateSpecAcceptance(bad('tasks.md'), bad('requirements.md'), { ledgerV1: true }).length).toBeGreaterThan(0);
    expect(specExitNeedsApproval('ledger-v1', 'auto')).toBe(true);
  });
});
