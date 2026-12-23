// @vitest-environment jsdom
import { createApp, h, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import RcDeviceSwitcher from '../../../src/renderer/features/sidebar/RcDeviceSwitcher.vue';
import { getByRole, pointerDown, queryAllByRole, queryByRole, settle } from './helpers/dom';

const DEVICES = [
  {
    device_id: 'dev-1',
    alias: 'Workstation',
    status: 'online',
    platform: 'darwin',
    client_version: 'kimi-code-desktop/1.0.4',
    local_base_url: 'http://127.0.0.1:58627',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    last_remote_access_at: '2026-01-01T00:00:00.000Z',
  },
  {
    device_id: 'dev-2',
    alias: 'Laptop',
    status: 'online',
    platform: 'linux',
    client_version: 'kimi-code/2.1.1',
    local_base_url: 'http://127.0.0.1:58627',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    last_remote_access_at: '2026-01-01T00:00:00.000Z',
  },
  {
    device_id: 'dev-3',
    alias: 'Old box',
    status: 'offline',
    platform: 'win32',
    client_version: 'kimi-code/2.0.0',
    local_base_url: 'http://127.0.0.1:58627',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    last_remote_access_at: '2026-01-01T00:00:00.000Z',
  },
];

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Promise.resolve(
        new Response(JSON.stringify({ devices: DEVICES, max_devices: 3 }), { status: 200 }),
      ),
    ),
  );
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.querySelectorAll('.rc-dev-menu').forEach((el) => el.remove());
  window.history.replaceState(null, '', '/');
  window.sessionStorage.clear();
});

function mount(): HTMLElement {
  app = createApp({ render: () => h(RcDeviceSwitcher) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({
    render: () => h('svg', { 'data-icon': name }),
  }));
  app.mount(host);
  return host;
}

describe('RcDeviceSwitcher', () => {
  it('stays hidden outside rc mode and never fetches', async () => {
    window.history.replaceState(null, '', '/');
    const root = mount();
    await Promise.resolve();
    expect(root.querySelector('.rc-dev-trigger')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('lists online and offline devices with the current one marked', async () => {
    window.history.replaceState(null, '', '/devices/dev-1/?rc=1&from=kimi_code_desktop');
    const root = mount();
    await vi.waitFor(() => {
      expect(root.querySelector('.rc-dev-trigger')?.textContent).toContain('Workstation');
    });

    root.querySelector<HTMLButtonElement>('.rc-dev-trigger')!.click();
    await vi.waitFor(() => {
      expect(document.body.querySelector('.rc-dev-menu')).not.toBeNull();
    });
    const menu = document.body.querySelector('.rc-dev-menu') as HTMLElement;
    expect(menu.textContent).toContain('Connectable');
    expect(menu.textContent).toContain('Workstation');
    expect(menu.textContent).toContain('Laptop');
    expect(menu.textContent).toContain('Unavailable');
    expect(menu.textContent).toContain('Old box');
    const current = menu.querySelector('[aria-current="true"]');
    expect(current?.textContent).toContain('Workstation');
  });

  it('shows the failure state when the device list cannot load', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('network down'))),
    );
    window.history.replaceState(null, '', '/devices/dev-1/?rc=1');
    const root = mount();

    root.querySelector<HTMLButtonElement>('.rc-dev-trigger')!.click();
    await vi.waitFor(() => {
      expect(document.body.querySelector('.rc-dev-menu')?.textContent).toContain(
        'Failed to load devices',
      );
    });
  });

  async function openMenu(): Promise<HTMLElement> {
    const root = mount();
    await vi.waitFor(() => expect(root.querySelector('button')?.textContent).toContain('Workstation'));
    root.querySelector('button')!.click();
    await vi.waitFor(() => expect(queryAllByRole(document.body, 'button', { name: /Laptop/ })).toHaveLength(1));
    return getByRole(document.body, 'dialog');
  }

  it('goes to another online device and stays put for the one in use', async () => {
    window.history.replaceState(null, '', '/devices/dev-1/?rc=1');
    const menu = await openMenu();
    const assign = vi.fn();
    vi.stubGlobal('location', Object.assign(new URL(window.location.href), { assign }));

    getByRole(menu, 'button', { name: /Workstation/ }).click();
    expect(assign).not.toHaveBeenCalled();
    getByRole(menu, 'button', { name: /Laptop/ }).click();
    expect(assign.mock.calls).toEqual([['/devices/dev-2/?rc=1']]);
    vi.unstubAllGlobals();
  });

  it.each([
    ['Escape', () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
    ['a click elsewhere', () => pointerDown(document.body)],
    ['a second click on the device name', () => host.querySelector('button')!.click()],
  ])('closes the device menu with %s', async (_case, close) => {
    window.history.replaceState(null, '', '/devices/dev-1/?rc=1');
    const menu = await openMenu();
    const elsewhere: string[] = [];
    const page = new AbortController();
    document.body.addEventListener('keydown', (event) => { elsewhere.push(event.key); }, { signal: page.signal });
    pointerDown(menu);
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await settle();
    expect(queryByRole(document.body, 'dialog')).toBe(menu);
    expect(host.querySelector('button')!.getAttribute('aria-expanded')).toBe('true');

    close();
    page.abort();
    expect(elsewhere).toEqual(['ArrowDown']);
    await vi.waitFor(() => expect(queryByRole(document.body, 'dialog')).toBeNull(), { interval: 5, timeout: 4000 });
    expect(host.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
  });
});
