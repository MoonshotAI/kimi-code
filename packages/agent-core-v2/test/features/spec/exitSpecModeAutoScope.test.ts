import { describe, expect, it } from 'bun:test';

import { specExitNeedsApproval } from '#/features/spec/specFormat';

describe('exit spec mode in auto scope', () => {
  it('still requires approval for ledger-v1 in auto', () => {
    expect(specExitNeedsApproval('ledger-v1', 'auto')).toBe(true);
  });

  it('keeps legacy auto approval-free', () => {
    expect(specExitNeedsApproval('legacy', 'auto')).toBe(false);
  });
});
