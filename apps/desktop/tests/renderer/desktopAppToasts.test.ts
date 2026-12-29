// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { showBarToast } from '../../src/renderer/client/client';
import { warningsStore } from '../../src/renderer/client/stores';
import type { BrowserToastSync } from '../../src/shared/browser-toast';
import DesktopAppToasts from '../../src/renderer/components/DesktopAppToasts.vue';

let app: App | null = null;
let host: HTMLDivElement;
let syncs: BrowserToastSync[];

beforeEach(() => {
  syncs = [];
  (window as unknown as { kimiDesktop: unknown }).kimiDesktop = {
    browserOverlaySupported: true,
    browserToastSync: (payload: BrowserToastSync) => {
      syncs.push(payload);
    },
    onBrowserToastEvent: () => () => {},
  };
  host = document.createElement('div');
  document.body.append(host);
  warningsStore().setWarnings([]);
  app = createApp({ render: () => h(DesktopAppToasts) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  warningsStore().setWarnings([]);
  delete (window as unknown as { kimiDesktop?: unknown }).kimiDesktop;
});

describe('DesktopAppToasts native surface', () => {
  it('forwards the toast tone as the native item variant', async () => {
    showBarToast({ tone: 'success', title: 'Saved' });
    await nextTick();
    await vi.waitFor(() => {
      const item = syncs.at(-1)?.groups.flatMap((group) => group.items).find((entry) => entry.title === 'Saved');
      expect(item).toMatchObject({ layout: 'bar', variant: 'success', title: 'Saved' });
    });
  });
});
