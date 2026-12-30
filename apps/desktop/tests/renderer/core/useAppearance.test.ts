// @vitest-environment jsdom
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('theme switch transition guard', () => {
  const root = document.documentElement;
  let frames: FrameRequestCallback[] = [];
  let systemDark = false;
  let systemListeners: (() => void)[] = [];

  function runFrame(): void {
    const pending = frames;
    frames = [];
    for (const frame of pending) frame(0);
  }

  async function loadAppearance() {
    const { useAppearance } = await import('../../../src/renderer/core/composables/useAppearance');
    return useAppearance();
  }

  beforeEach(() => {
    vi.resetModules();
    frames = [];
    systemDark = false;
    systemListeners = [];
    localStorage.clear();
    delete root.dataset['themeSwitching'];
    delete root.dataset['colorScheme'];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return systemDark;
      },
      addEventListener: (_type: string, listener: () => void) => {
        systemListeners.push(listener);
      },
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('suspends transitions for two frames when the effective theme changes', async () => {
    const { setColorScheme } = await loadAppearance();
    expect(root.dataset['colorScheme']).toBe('system');
    expect(root.dataset['themeSwitching']).toBeUndefined();

    setColorScheme('dark');
    await nextTick();
    expect(root.dataset['colorScheme']).toBe('dark');
    expect(root.dataset['themeSwitching']).toBe('');

    runFrame();
    expect(root.dataset['themeSwitching']).toBe('');
    runFrame();
    expect(root.dataset['themeSwitching']).toBeUndefined();
  });

  it('leaves transitions alone when the setting changes but the effective theme does not', async () => {
    const { setColorScheme } = await loadAppearance();

    setColorScheme('light');
    await nextTick();
    expect(root.dataset['colorScheme']).toBe('light');
    expect(root.dataset['themeSwitching']).toBeUndefined();
  });

  it('suspends transitions when the system theme flips while following the system', async () => {
    const { setColorScheme } = await loadAppearance();
    expect(systemListeners).toHaveLength(1);

    systemDark = true;
    systemListeners[0]!();
    expect(root.dataset['themeSwitching']).toBe('');
    runFrame();
    runFrame();
    expect(root.dataset['themeSwitching']).toBeUndefined();

    setColorScheme('dark');
    await nextTick();
    expect(root.dataset['themeSwitching']).toBeUndefined();

    systemDark = false;
    systemListeners[0]!();
    expect(root.dataset['themeSwitching']).toBeUndefined();
  });
});
