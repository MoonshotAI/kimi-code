// @vitest-environment jsdom
import { createApp, h, nextTick } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { KNOWN_PLUGIN_ICON_NAMES } from '../../../../../packages/agent-core-v2/src/features/plugin/app/uiContract';
import { resolvePluginContributionIcon } from '../../../src/renderer/client/plugins/uiPluginHost';
import { resolvePluginIcon } from '../../../src/renderer/composables/usePluginIcons';
import ItemIcon from '../../../src/renderer/features/plugins/ItemIcon.vue';
import { IconResolverKey } from '../../../src/renderer/ui/iconResolver';
import {
  getIcon,
  ICONS,
  PLUGIN_ICON_ALIASES,
  resolveBuiltinIconName,
  type IconName,
} from '../../../src/renderer/ui/icons/icons';

describe('ItemIcon', () => {
  let host: HTMLElement | undefined;
  let app: ReturnType<typeof createApp> | undefined;

  afterEach(() => {
    app?.unmount();
    host?.remove();
    app = undefined;
    host = undefined;
  });

  async function mountIcon(src?: string): Promise<HTMLElement> {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(ItemIcon, { src }),
    });
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await nextTick();
    return host;
  }

  it('renders base64 data:image icons encoded from up to 256 KB local plugin icon files and falls back on error', async () => {
    const nearLimitDataUri = `data:image/png;base64,${Buffer.alloc(220 * 1024, 7).toString('base64')}`;
    const el = await mountIcon(nearLimitDataUri);
    const img = el.querySelector<HTMLImageElement>('.plugin-icon__image');
    expect(img?.getAttribute('src')).toBe(nearLimitDataUri);

    img!.dispatchEvent(new Event('error'));
    await nextTick();
    expect(el.querySelector('.plugin-icon__image')).toBeNull();
    expect(el.querySelector('svg')).not.toBeNull();
  });

  it('rejects credentialed or unsafe icon URLs and falls back to the default plugin glyph', async () => {
    const el = await mountIcon('https://user:secret@catalog.example.com/icon.png');
    expect(el.querySelector('.plugin-icon__image')).toBeNull();
    expect(el.querySelector('svg')).not.toBeNull();
  });

  it('renders high-frequency Lucide icon names and aliases as distinct built-in SVGs and stays 100% synced with KNOWN_PLUGIN_ICON_NAMES', async () => {
    const desktopSupported = new Set([...Object.keys(ICONS), ...Object.keys(PLUGIN_ICON_ALIASES)]);
    expect([...KNOWN_PLUGIN_ICON_NAMES].toSorted()).toEqual([...desktopSupported].toSorted());

    const defaultEl = await mountIcon('plugin');
    const defaultSvgHtml = defaultEl.querySelector('svg')?.outerHTML;
    expect(defaultSvgHtml).toBeTruthy();
    app?.unmount();
    host?.remove();
    app = undefined;
    host = undefined;

    for (const lucideName of [
      'activity',
      'credit-card',
      'message-circle',
      'message-square',
      'file-text',
      'git-pull-request',
      'git-branch',
      'terminal',
      'check-circle',
      'alert-circle',
      'sliders',
      'sliders-horizontal',
      'layers',
      'clock',
      'user',
      'users',
      'shield',
      'zap',
      'database',
      'globe',
      'book-open',
      'cpu',
      'eye',
    ]) {
      const resolved = resolveBuiltinIconName(lucideName);
      expect(resolved, lucideName).not.toBeNull();
      expect(resolvePluginIcon(lucideName)).toBe(resolved);
      expect(
        resolvePluginContributionIcon({ pluginId: 'sample-plugin', rawIcon: lucideName }).iconName,
      ).toBe(resolved);

      const el = await mountIcon(lucideName);
      const svg = el.querySelector('svg');
      expect(svg, lucideName).not.toBeNull();
      expect(svg?.outerHTML, lucideName).not.toBe(defaultSvgHtml);
      app?.unmount();
      host?.remove();
      app = undefined;
      host = undefined;
    }
  });
});
