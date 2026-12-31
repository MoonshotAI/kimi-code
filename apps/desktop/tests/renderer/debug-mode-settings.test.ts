// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { STORAGE_KEYS } from '../../src/renderer/core/lib';
import { resetClientApi, resetKimiClientDeps } from '../../src/renderer/client/client';
import { useDebugContextOverlay } from '../../src/renderer/client/composables';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import { setDebugModeEnabled } from '../../src/renderer/client/lib/trace';

vi.mock('../../src/renderer/markdown', () => ({
  Markdown: defineComponent({ render: () => h('div') }),
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
}));

let app: App | null = null;
let stopClient: () => void = () => {};

afterEach(() => {
  stopClient();
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  useDebugContextOverlay().setDebugContextVisible(true);
  setDebugModeEnabled(false);
  localStorage.clear();
  resetClientApi();
  resetKimiClientDeps();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await nextTick();
}

async function mountSettings(): Promise<void> {
  vi.stubGlobal('kimiDesktop', undefined);
  const { IconResolverKey } = await import('../../src/renderer/ui');
  const { KimiI18nKey } = await import('../../src/renderer/i18n');
  const { initClientApi, setKimiClientDeps, startKimiClient } = await import('../../src/renderer/client/client');
  const { clientPinia } = await import('../../src/renderer/client/stores');
  const { default: i18n } = await import('../../src/renderer/locale');
  const { default: SettingsDialog } = await import(
    '../../src/renderer/components/settings/SettingsDialog.vue'
  );
  initClientApi(createFakeKimiWebApi());
  setKimiClientDeps({ t: (key: string) => key } as never);
  stopClient = startKimiClient();

  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(SettingsDialog, {
        colorScheme: 'light',
        fontScale: 'medium',
        notify: false,
        notifySound: false,
        onFetchUsage: async () => ({ kind: 'error' }) as never,
      }),
  });
  app.use(i18n);
  app.use(clientPinia);
  app.provide(KimiI18nKey, { t: (key: string) => key });
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
  app.mount(host);
  await flush();
}

function contextSwitch(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('.debug-context-row [role="switch"]');
}

describe('debug mode settings', () => {
  it('nests a hidden-context switch under debug mode that stays in sync with the chat toggle', async () => {
    await mountSettings();
    expect(document.querySelector('.debug-context-row')).toBeNull();

    setDebugModeEnabled(true);
    await flush();
    expect(contextSwitch()?.getAttribute('aria-checked')).toBe('true');

    const { default: i18n } = await import('../../src/renderer/locale');
    const debugRow = document
      .querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${i18n.global.t('settings.debugMode')}"]`)!
      .closest('.settings-row');
    const group = document.querySelector<HTMLElement>('.debug-context-row')!.parentElement!;
    expect(group.contains(debugRow)).toBe(true);
    expect(group.classList.contains('debug-group--nested')).toBe(true);
    expect(group.parentElement?.classList.contains('settings-section__list')).toBe(true);

    contextSwitch()!.click();
    await flush();
    expect(contextSwitch()?.getAttribute('aria-checked')).toBe('false');
    expect(useDebugContextOverlay().showDebugContext.value).toBe(false);
    expect(localStorage.getItem(STORAGE_KEYS.debugContextHidden)).toBe('1');

    useDebugContextOverlay().toggleDebugContext();
    await flush();
    expect(contextSwitch()?.getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem(STORAGE_KEYS.debugContextHidden)).toBeNull();

    setDebugModeEnabled(false);
    await flush();
    expect(document.querySelector('.debug-context-row')).toBeNull();
  }, 60_000);

  it('starts with hidden context off when it was turned off before a reload', async () => {
    localStorage.setItem(STORAGE_KEYS.debugContextHidden, '1');
    vi.resetModules();
    const { useDebugContextOverlay: reloaded } = await import('../../src/renderer/client/composables');

    expect(reloaded().debugContextVisible.value).toBe(false);
  }, 60_000);

  it('keeps the full debug mode description next to the lock notice when locked by ?debug=1', async () => {
    const originalHref = window.location.href;
    window.history.replaceState(null, '', '/?debug=1');
    vi.resetModules();
    try {
      await mountSettings();
      const { default: i18n } = await import('../../src/renderer/locale');
      const fullHint = i18n.global.t('settings.debugModeHint');
      const lockNotice = i18n.global.t('settings.debugModeLockedByUrl');
      const debugSwitch = document.querySelector<HTMLButtonElement>(
        `[role="switch"][aria-label="${i18n.global.t('settings.debugMode')}"]`,
      )!;
      const row = debugSwitch.closest('.settings-row')!;
      const hints = [...row.querySelectorAll('.about-row-hint')].map((el) => el.textContent?.trim());

      expect(debugSwitch.disabled).toBe(true);
      expect(hints).toEqual([fullHint, lockNotice]);

      (row as HTMLElement).click();
      await flush();
      expect(debugSwitch.getAttribute('aria-checked')).toBe('true');
    } finally {
      window.history.replaceState(null, '', originalHref);
    }
  }, 60_000);
});
