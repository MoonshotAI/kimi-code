// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { createFakeKimiWebApi } from '@moonshot-ai/app-client/testing';
import { resetClientApi, resetKimiClientDeps } from '@moonshot-ai/app-client/client';

const here = dirname(fileURLToPath(import.meta.url));
const settingsCommonCss = readFileSync(
  resolve(here, '../../../../packages/app-components/src/settings/settings-common.css'),
  'utf8',
);
const segmentedControlSource = readFileSync(
  resolve(here, '../../../../packages/app-ui/src/components/ui/SegmentedControl.vue'),
  'utf8',
);

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: defineComponent({ render: () => h('div') }),
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
}));

let app: App | null = null;
let stopClient: () => void = () => {};
let styleEl: HTMLStyleElement | null = null;

afterEach(() => {
  stopClient();
  app?.unmount();
  app = null;
  styleEl?.remove();
  styleEl = null;
  document.body.innerHTML = '';
  resetClientApi();
  resetKimiClientDeps();
});

it('moves settings segmented controls below their label intact instead of wrapping a lone option', async () => {
  const segmentedCss = Array.from(
    segmentedControlSource.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g),
    (match) => match[1] ?? '',
  ).join('\n');
  styleEl = document.createElement('style');
  styleEl.textContent = `${segmentedCss}\n${settingsCommonCss}`;
  document.head.append(styleEl);

  const { IconResolverKey } = await import('@moonshot-ai/app-ui');
  const { KimiI18nKey } = await import('@moonshot-ai/app-i18n');
  const { initClientApi, setKimiClientDeps, startKimiClient } = await import('@moonshot-ai/app-client/client');
  const { clientPinia } = await import('@moonshot-ai/app-client/stores');
  const { default: i18n } = await import('../../src/renderer/i18n');
  const { default: SettingsDialog } = await import('../../src/renderer/components/settings/SettingsDialog.vue');
  initClientApi(createFakeKimiWebApi());
  setKimiClientDeps({ t: (key: string) => key } as never);
  stopClient = startKimiClient();

  const onSetFontScale = vi.fn();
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
        onSetFontScale,
      }),
  });
  app.use(i18n);
  app.use(clientPinia);
  app.provide(KimiI18nKey, { t: (key: string) => key });
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
  app.mount(host);
  for (let i = 0; i < 6; i++) await nextTick();

  const rows = [...document.querySelectorAll<HTMLElement>('.settings-dialog .row:has(> .ui-seg)')];
  expect(rows.some((row) => row.classList.contains('font-size-row'))).toBe(true);
  for (const row of rows) {
    const control = row.querySelector<HTMLElement>(':scope > .ui-seg')!;
    expect(getComputedStyle(row).flexWrap).toBe('wrap');
    expect(getComputedStyle(control).flexWrap).toBe('nowrap');
    expect(getComputedStyle(control).flexShrink).toBe('0');
  }

  const fontOptions = document.querySelectorAll<HTMLButtonElement>('.settings-dialog .font-size-row .ui-seg__item');
  fontOptions[fontOptions.length - 1]!.click();
  expect(onSetFontScale).toHaveBeenCalledWith('xlarge');
}, 60_000);
