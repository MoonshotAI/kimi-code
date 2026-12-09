import { describe, expect, it } from 'bun:test';

import { parseScopeMatrix } from '#/features/spec/specScopeMatrix';
import { specExitNeedsApproval } from '#/features/spec/specFormat';

const VALID = [
  '## Scope-Matrix',
  '```json',
  JSON.stringify({
    version: 1,
    dimensions: [
      { id: 'account', toy: 'single balance', fullProduction: 'accounts and transfers', active: true },
      { id: 'sync', toy: 'none', fullProduction: 'multi-device sync', active: false },
    ],
  }),
  '```',
].join('\n');

describe('spec scope matrix', () => {
  it('parses dimensions and keeps active as the full-production decision', () => {
    const result = parseScopeMatrix(VALID);
    expect(result.error).toBeUndefined();
    expect(result.matrix?.dimensions).toHaveLength(2);
    expect(result.matrix?.dimensions[0]).toMatchObject({ id: 'account', active: true });
    expect(result.matrix?.dimensions[1]).toMatchObject({ id: 'sync', active: false });
  });

  it('rejects a missing, malformed, empty or duplicate matrix', () => {
    expect(parseScopeMatrix('# Spec')).toEqual({ error: 'Scope-Matrix is missing' });
    expect(parseScopeMatrix('Scope-Matrix\n```json\n{}\n```').error).toBe('Scope-Matrix version must be 1');
    expect(parseScopeMatrix('Scope-Matrix\n```json\nnot json\n```').error).toBe(
      'Scope-Matrix JSON is malformed',
    );
    expect(
      parseScopeMatrix('Scope-Matrix\n```json\n{"version":1,"dimensions":[]}\n```').error,
    ).toBe('Scope-Matrix dimensions must not be empty');
    expect(
      parseScopeMatrix(
        'Scope-Matrix\n```json\n{"version":1,"dimensions":[{"id":"a","toy":"x","fullProduction":"y","active":true},{"id":"a","toy":"x","fullProduction":"y","active":true}]}\n```',
      ).error,
    ).toBe('Scope-Matrix duplicate dimension a');
  });

  it('requires approval for the ledger-v1 auto exit', () => {
    expect(specExitNeedsApproval('ledger-v1', 'auto')).toBe(true);
    expect(specExitNeedsApproval('legacy', 'auto')).toBe(false);
  });
});
