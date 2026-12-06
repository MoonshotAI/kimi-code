import { afterEach, describe, expect, it } from 'bun:test';

import { getLocale, setLocale, setLocaleFromVsCodeLanguage, t } from '../src/i18n';

const initialLocale = getLocale();

afterEach(() => {
  setLocale(initialLocale);
});

describe('vscode extension host i18n', () => {
  it('interpolates params into the English tree by default', () => {
    setLocale('en');
    expect(t('turn.endedWithReason', { reason: 'blocked' })).toBe('Turn ended with reason: blocked');
  });

  it('reads the Chinese tree once the locale is switched', () => {
    setLocale('zh');
    expect(t('runtime.closed')).toBe('Kimi 运行时已关闭。');
    expect(t('auth.switchWorkspace.notLoggedIn')).toBe('尚未登录 Kimi Code。');
  });

  it('falls back to English for a key the active locale lacks', () => {
    setLocale('en');
    expect(t('runtime.sessionWorkDirMismatch')).toBe(
      'The selected session belongs to a different working directory.',
    );
  });

  it('maps the VS Code UI language onto a supported locale', () => {
    setLocaleFromVsCodeLanguage('zh-cn');
    expect(getLocale()).toBe('zh');
    setLocaleFromVsCodeLanguage('en');
    expect(getLocale()).toBe('en');
    setLocaleFromVsCodeLanguage(undefined);
    expect(getLocale()).toBe('en');
  });
});
