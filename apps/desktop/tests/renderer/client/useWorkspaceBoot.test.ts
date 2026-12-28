import { describe, expect, it } from 'vitest';

import { useWorkspaceBoot } from '../../../src/renderer/client/composables/useWorkspaceBoot';

describe('useWorkspaceBoot', () => {
  it('returns one shared boot that has not loaded yet', () => {
    const { initialized, bootStage } = useWorkspaceBoot();

    expect(useWorkspaceBoot()).toBe(useWorkspaceBoot());
    expect(initialized.value).toBe(false);
    expect(bootStage.value).toBe('auth');
  });
});
