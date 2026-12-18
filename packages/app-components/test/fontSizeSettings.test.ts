// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IconResolverKey } from '@moonshot-ai/app-ui';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  document.documentElement.removeAttribute('style');
  delete document.documentElement.dataset['fontSizes'];
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  localStorage.clear();
  document.documentElement.removeAttribute('style');
  delete document.documentElement.dataset['fontSizes'];
});

async function mountRows(targets: Array<'ui' | 'transcript' | 'code'>) {
  const { createKimiI18n } = await import('@moonshot-ai/app-i18n');
  const { default: FontSettingsRow } = await import('../src/settings/FontSettingsRow.vue');
  app = createApp({
    render: () => h('div', targets.map((target) => h(FontSettingsRow, { target }))),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, () => ({ render: () => h('svg') }));
  app.mount(host);
}

describe('independent UI / Chat / Code font sizes', () => {
  it('migrates a legacy four-step fontScale into UI and Chat sizes while keeping Code at its default', async () => {
    localStorage.setItem('kimi-web.font-scale', 'large');
    const { useFontPrefs } = await import('@moonshot-ai/app-core/composables');
    const { fontPrefs } = useFontPrefs();
    expect(fontPrefs.value.ui.size).toBe(16);
    expect(fontPrefs.value.transcript.size).toBe(16);
    expect(fontPrefs.value.code.size).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--base-font')).toBe('16px');
    expect(document.documentElement.style.getPropertyValue('--user-transcript-size')).toBe('16px');
    expect(document.documentElement.style.getPropertyValue('--user-code-size')).toBe('');
    expect(document.documentElement.dataset['fontSizes']).toBe('16/16/12');
  });

  it('clamps UI and Chat to 12–18px and Code to 10–16px, and resets cleared values to defaults', async () => {
    const { FONT_SIZE_DEFAULTS, useFontPrefs } = await import('@moonshot-ai/app-core/composables');
    const { fontPrefs, setFontPref } = useFontPrefs();
    setFontPref('ui', { size: 22 });
    setFontPref('transcript', { size: 9 });
    setFontPref('code', { size: 20 });
    await nextTick();
    expect(fontPrefs.value.ui.size).toBe(18);
    expect(fontPrefs.value.transcript.size).toBe(12);
    expect(fontPrefs.value.code.size).toBe(16);
    expect(document.documentElement.style.getPropertyValue('--base-font')).toBe('18px');
    expect(document.documentElement.style.getPropertyValue('--user-transcript-size')).toBe('12px');
    expect(document.documentElement.style.getPropertyValue('--user-code-size')).toBe('16px');
    expect(document.documentElement.dataset['fontSizes']).toBe('18/12/16');

    setFontPref('code', { size: 8 });
    await nextTick();
    expect(fontPrefs.value.code.size).toBe(10);
    expect(document.documentElement.style.getPropertyValue('--user-code-size')).toBe('10px');

    setFontPref('ui', { size: null });
    setFontPref('transcript', { size: null });
    setFontPref('code', { size: null });
    await nextTick();
    expect(document.documentElement.dataset['fontSizes']).toBe(
      `${FONT_SIZE_DEFAULTS.ui}/${FONT_SIZE_DEFAULTS.transcript}/${FONT_SIZE_DEFAULTS.code}`,
    );
  });

  it('renders only a numeric size input on every font row without family subpage buttons', async () => {
    const { useFontPrefs } = await import('@moonshot-ai/app-core/composables');
    await mountRows(['ui', 'transcript', 'code']);
    const inputs = Array.from(host.querySelectorAll<HTMLInputElement>('.fs-row input'));
    expect(inputs).toHaveLength(3);
    expect(host.querySelectorAll('[data-settings-subpage-origin]')).toHaveLength(0);
    const [uiInput, chatInput, codeInput] = inputs;
    expect(uiInput.placeholder).toBe('14');
    expect(chatInput.placeholder).toBe('14');
    expect(codeInput.placeholder).toBe('12');
    expect(codeInput.getAttribute('aria-valuemin')).toBe('10');
    expect(codeInput.getAttribute('aria-valuemax')).toBe('16');

    codeInput.value = '15';
    codeInput.dispatchEvent(new Event('input'));
    codeInput.dispatchEvent(new FocusEvent('blur'));
    await nextTick();
    expect(useFontPrefs().fontPrefs.value.code.size).toBe(15);
    expect(useFontPrefs().fontPrefs.value.ui.size).toBeNull();
  });
});
