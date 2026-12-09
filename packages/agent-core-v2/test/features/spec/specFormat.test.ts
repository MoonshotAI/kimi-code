import { describe, expect, it } from 'bun:test';

import {
  specExitNeedsApproval,
  specFormatFromRequirements,
  validateSpecFormat,
} from '#/features/spec/specFormat';

describe('spec format', () => {
  it('reads the top-level format and defaults to legacy', () => {
    expect(specFormatFromRequirements('Spec-Format: ledger-v1\n\n# Spec')).toBe('ledger-v1');
    expect(specFormatFromRequirements('# Spec\n\nSpec-Format: ledger-v1')).toBe('legacy');
    expect(specFormatFromRequirements('# Spec')).toBe('legacy');
  });

  it('rejects an unknown format but accepts legacy explicitly', () => {
    expect(validateSpecFormat('Spec-Format: ledger-v1\n')).toBeUndefined();
    expect(validateSpecFormat('Spec-Format: legacy\n')).toBeUndefined();
    expect(validateSpecFormat('Spec-Format: v2\n')).toBe('unknown Spec-Format: v2');
  });

  it('forces approval for ledger-v1 even in auto mode', () => {
    expect(specExitNeedsApproval('ledger-v1', 'auto')).toBe(true);
    expect(specExitNeedsApproval('legacy', 'auto')).toBe(false);
    expect(specExitNeedsApproval('legacy', 'manual')).toBe(true);
    expect(specExitNeedsApproval('ledger-v1', 'yolo')).toBe(true);
  });
});
