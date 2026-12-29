// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadOnboarded } from '../../../src/renderer/core/lib';
import { useOnboarding } from '../../../src/renderer/client/composables/useOnboarding';

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('useOnboarding', () => {
  it('shares the finished onboarding with every caller and tells the desktop shell once it is done', () => {
    const setDesktopOnboarded = vi.fn();
    vi.stubGlobal('kimiDesktop', { setOnboarded: setDesktopOnboarded });
    const { onboarded } = useOnboarding();
    const { setOnboarded } = useOnboarding();

    setOnboarded(true);

    expect(onboarded.value).toBe(true);
    expect(loadOnboarded()).toBe(true);
    expect(setDesktopOnboarded).toHaveBeenCalledTimes(1);

    setOnboarded(false);

    expect(onboarded.value).toBe(false);
    expect(setDesktopOnboarded).toHaveBeenCalledTimes(1);
  });
});
