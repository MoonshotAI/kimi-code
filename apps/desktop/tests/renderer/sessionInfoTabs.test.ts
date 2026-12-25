// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { createKimiI18n } from '../../src/renderer/i18n';
import type { PanelTab } from '../../src/renderer/client/composables';
import { __resetPluginsForTests, usePlugins } from '../../src/renderer/client/composables';
import {
  __resetUiPluginHostForTests,
  registerUiPluginMetadata,
} from '../../src/renderer/client/plugins';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';

import SessionInfoTabs from '../../src/renderer/components/chat/SessionInfoTabs.vue';
import PanelLauncher from '../../src/renderer/components/panel/PanelLauncher.vue';
import type { PanelLauncherItem } from '../../src/renderer/lib/panelLauncher';

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  __resetUiPluginHostForTests();
  __resetPluginsForTests();
});

function tabs(count: number): PanelTab[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `tab-${index + 1}`,
    type: 'file',
    title: `File ${index + 1}.vue`,
  }));
}

function mount(props: Record<string, unknown>, component: unknown = SessionInfoTabs): HTMLDivElement {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(component as never, props);
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  return host;
}

describe('SessionInfoTabs', () => {
  it('preserves tab order, limits the list to five and opens the right panel for overflow', async () => {
    const showTabs = vi.fn();
    const el = mount({ tabs: tabs(7), available: [], onShowTabs: showTabs });
    await nextTick();

    expect(el.textContent).toContain('已打开标签页');
    expect(el.querySelector('.sit-count')).toBeNull();
    expect(el.querySelector('.sit-more')?.textContent).toBe('查看更多（7+）');
    expect(el.querySelector('.sit-more .kw-icon')).toBeNull();
    expect([...el.querySelectorAll('.sit-opened')].map(button => button.textContent)).toEqual([
      'File 1.vue', 'File 2.vue', 'File 3.vue', 'File 4.vue', 'File 5.vue',
    ]);
    expect(el.textContent).not.toContain('File 6.vue');

    el.querySelector<HTMLButtonElement>('.sit-more')!.click();
    await nextTick();
    expect(showTabs).toHaveBeenCalledOnce();
    expect(el.querySelectorAll('.sit-opened')).toHaveLength(5);
    expect(el.textContent).not.toContain('File 6.vue');
  });

  it('omits overflow controls at five tabs and emits available tab actions', async () => {
    const open = vi.fn();
    const available: PanelLauncherItem[] = [
      { type: 'diff', icon: 'file-diff', label: '改动', keys: [], disabled: false },
      { type: 'browser', icon: 'browser', label: '浏览器', keys: [], disabled: false },
      { type: 'term', icon: 'terminal', label: '终端', keys: [], disabled: true },
      { type: 'inspector', icon: 'inspector', label: '调试面板', keys: [], disabled: false },
    ];
    const el = mount({ tabs: tabs(5), available, onOpen: open });
    await nextTick();

    expect(el.querySelector('.sit-count')).toBeNull();
    expect(el.querySelector('.sit-more')).toBeNull();
    expect(el.textContent).toContain('可打开');
    expect(el.textContent).not.toContain('改动');
    expect(el.textContent).not.toContain('调试面板');
    const buttons = el.querySelectorAll<HTMLButtonElement>('.sit-available');
    expect(buttons).toHaveLength(2);
    expect(buttons[1]!.disabled).toBe(true);
    buttons[0]!.click();
    buttons[1]!.click();
    expect(open).toHaveBeenCalledExactlyOnceWith('browser');
  });

  it('renders custom plugin panel iconUrl in PanelLauncher and SessionInfoTabs and falls back to built-in Icon on error', async () => {
    const svgDataUri =
      'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PGNpcmNsZSBjeD0iOCIgY3k9IjgiIHI9IjYiLz48L3N2Zz4=';
    const summary = {
      id: 'custom-launcher-ext',
      displayName: 'Custom Launcher',
      version: '1.0.0',
      enabled: true,
      state: 'ok' as const,
      skillCount: 0,
      mcpServerCount: 0,
      enabledMcpServerCount: 0,
      hookCount: 0,
      commandCount: 0,
      hasErrors: false,
      source: 'local-path' as const,
      origin: 'custom' as const,
      installedAt: '2026-12-22T00:00:00.000Z',
      icon: svgDataUri,
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        icon: svgDataUri,
        panels: [{ id: 'insp', title: 'Custom Inspector' }],
      },
    };
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [summary];
    registerUiPluginMetadata(summary);

    const launcherEl = mount(
      {
        canOpenDiff: true,
        canOpenFiles: true,
        canOpenTerm: false,
        canOpenBrowser: false,
        canOpenBtw: true,
      },
      PanelLauncher,
    );
    await nextTick();

    const customImg = launcherEl.querySelector<HTMLImageElement>('img.pl-custom-icon');
    expect(customImg).not.toBeNull();
    expect(customImg?.getAttribute('src')).toBe(svgDataUri);

    customImg!.dispatchEvent(new Event('error'));
    await nextTick();
    expect(launcherEl.querySelector('img.pl-custom-icon')).toBeNull();

    app?.unmount();
    host?.remove();

    const sitEl = mount({
      tabs: [
        {
          id: 'plugin-tab-1',
          type: 'plugin',
          title: 'Custom Inspector',
          presentation: { title: 'Custom Inspector', favicon: svgDataUri },
        },
      ],
      available: [],
    });
    await nextTick();

    const openedCustomIcons = sitEl.querySelectorAll<HTMLImageElement>('img.sit-custom-icon');
    expect(openedCustomIcons).toHaveLength(2);
    expect(openedCustomIcons[0]?.getAttribute('src')).toBe(svgDataUri);
    expect(openedCustomIcons[1]?.getAttribute('src')).toBe(svgDataUri);
  });
});
