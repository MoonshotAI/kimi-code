// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installBrowserGaps } from './app/support/browser';

async function start() {
  vi.resetModules();
  const page = document.documentElement;
  delete page.dataset['colorScheme'];
  delete page.dataset['fontScale'];
  page.removeAttribute('style');
  const [appearance, fonts, language] = await Promise.all([
    import('../../src/renderer/core/composables/useAppearance'),
    import('../../src/renderer/core/composables/useFontPrefs'),
    import('../../src/renderer/locale'),
  ]);
  return {
    ...appearance.useAppearance(),
    ...fonts.useFontPrefs(),
    setLocale: language.setLocale,
    settingsTitle: () => language.i18n.global.t('settings.title'),
  };
}

beforeEach(() => {
  installBrowserGaps();
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('what the user picked in Settings', () => {
  it('is still the theme, size and font of the app after a restart', async () => {
    const app = await start();
    app.setColorScheme('dark');
    app.setFontScale('large');
    app.setFontPref('ui', { mode: 'custom', families: ['Fira Sans'] });

    await start();

    const page = document.documentElement;
    expect(page.dataset['colorScheme']).toBe('dark');
    expect(page.dataset['fontScale']).toBe('large');
    expect(page.style.getPropertyValue('--user-font-ui')).toBe('"Fira Sans"');
  });

  it('is still the language after a restart, even when the system speaks another one', async () => {
    vi.stubGlobal('navigator', { language: 'zh-CN' });
    const app = await start();
    expect(app.settingsTitle()).toBe('设置');
    app.setLocale('en');
    expect((await start()).settingsTitle()).toBe('Settings');

    vi.stubGlobal('navigator', { language: 'en-US' });
    const other = await start();
    other.setLocale('zh');
    expect((await start()).settingsTitle()).toBe('设置');
  });
});

describe('the language of the first start', () => {
  it.each([
    ['zh-CN', '设置'],
    ['zh-Hant-TW', '设置'],
    ['en-US', 'Settings'],
    ['ja-JP', 'Settings'],
  ])('on a system in %s', async (language, title) => {
    vi.stubGlobal('navigator', { language });
    expect((await start()).settingsTitle()).toBe(title);
  });
});
