// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ComposerAddMenu from '../../../src/renderer/features/composer/ComposerAddMenu.vue';
import { createKimiI18n } from '../../../src/renderer/i18n';

const originalUserAgent = window.navigator.userAgent;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  document.querySelectorAll('.sheet-root').forEach((sheet) => sheet.remove());
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: originalUserAgent });
});

async function openMenu(device: 'desktop' | 'phone') {
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: device === 'phone' ? IPHONE : originalUserAgent });
  const open = ref(false);
  const onPick = vi.fn();
  const onDismiss = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(ComposerAddMenu, { open: open.value, hasUpload: true, canCaptureScreenshot: false, canConfigureShortcut: false, onPick, onDismiss }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  open.value = true;
  await nextTick();
  await nextTick();
  const rows = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  const row = (name: string) => rows().find((entry) => entry.textContent?.includes(name))!;
  return { open, onPick, onDismiss, rows, row };
}

describe('the add menu of the message box', () => {
  it.each(['desktop', 'phone'] as const)('focuses the first entry and reports the chosen one on a %s', async (device) => {
    const menu = await openMenu(device);
    expect(document.activeElement).toBe(menu.rows()[0]);
    menu.row('Plan').click();
    expect(menu.onPick).toHaveBeenCalledWith('plan');
  });

  it('still runs the tapped entry when the tap itself has already closed the sheet', async () => {
    const menu = await openMenu('phone');
    const swarm = menu.row('Swarm');
    menu.open.value = false;
    await nextTick();
    swarm.click();
    expect(menu.onPick).toHaveBeenCalledWith('swarm');
  });

  it('walks the entries with the arrow keys and leaves on Escape', async () => {
    const menu = await openMenu('desktop');
    const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    press('ArrowDown');
    expect(document.activeElement).toBe(menu.rows()[1]);
    press('ArrowUp');
    press('ArrowUp');
    expect(document.activeElement).toBe(menu.rows().at(-1));
    press('ArrowDown');
    expect(document.activeElement).toBe(menu.rows()[0]);
    press('Escape');
    expect(menu.onDismiss).toHaveBeenCalledTimes(1);
  });
});
