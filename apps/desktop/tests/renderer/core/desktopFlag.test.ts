import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function flagsFor(search: string) {
  vi.stubGlobal('window', { location: { search } });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {} });
  vi.resetModules();
  return import('../../../src/renderer/core/lib/desktopFlag');
}

describe('desktop platform flags', () => {
  it('draws its own title bar in the Windows app', async () => {
    const flags = await flagsFor('?kimi_desktop=1&platform=win32');
    expect(flags.isWindowsDesktop).toBe(true);
    expect(flags.hasCustomTitleBar).toBe(true);
  });

  it.each(['?kimi_desktop=1&platform=darwin', '?platform=win32'])('keeps the system title bar for %s', async (search) => {
    const flags = await flagsFor(search);
    expect(flags.isWindowsDesktop).toBe(false);
    expect(flags.hasCustomTitleBar).toBe(false);
  });
});
