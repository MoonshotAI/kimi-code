// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import BrowserSitesPanel from '../../src/renderer/components/browser/BrowserSitesPanel.vue';
import type { NativeBrowserBridge } from '../../src/renderer/lib/nativeBrowser';
import type { BrowserSiteInfo } from '../../src/shared/browser-sites';

const mocks = vi.hoisted(() => ({
  bridge: {
    browserGetSites: vi.fn<NativeBrowserBridge['browserGetSites']>(),
    browserSetSitePermission: vi.fn<NativeBrowserBridge['browserSetSitePermission']>(),
  },
}));

vi.mock('../../src/renderer/lib/nativeBrowser', () => ({ getNativeBrowserBridge: () => mocks.bridge }));
vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

let app: App | undefined;
let host: HTMLDivElement;
let site: BrowserSiteInfo;

beforeEach(() => {
  vi.resetAllMocks();
  site = {
    origin: 'https://example.test',
    lastVisitedAt: 0,
    permissions: { notifications: 'allow', location: 'block' },
    cookieCount: 3,
  };
  mocks.bridge.browserGetSites.mockResolvedValue([site]);
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
});

async function mount(): Promise<void> {
  app = createApp(BrowserSitesPanel);
  app.mount(host);
  await mocks.bridge.browserGetSites.mock.results[0]?.value;
  await nextTick();
}

function button(text: string, root: ParentNode = host): HTMLButtonElement {
  const match = [...root.querySelectorAll<HTMLButtonElement>('button')].find(entry => entry.textContent?.trim() === text);
  if (match === undefined) throw new Error(`Missing button: ${text}`);
  return match;
}

function siteEntry(origin: string): HTMLButtonElement {
  const match = [...host.querySelectorAll<HTMLButtonElement>('button.row')].find(entry => entry.querySelector('.browser-sites-origin')?.textContent === origin);
  if (match === undefined) throw new Error(`Missing site: ${origin}`);
  return match;
}

function permission(name: string): HTMLButtonElement {
  const match = host.querySelector<HTMLButtonElement>(`[role="combobox"][aria-label="browser.sites.permissions.${name}"]`);
  if (match === null) throw new Error(`Missing permission: ${name}`);
  return match;
}

async function chooseAskForLocation(): Promise<void> {
  permission('location').click();
  await nextTick();
  button('browser.sites.states.ask', document.querySelector('[role="listbox"]')!).click();
  await nextTick();
}

it('loads sites on mount and lists their origins in order while filtering the search query', async () => {
  mocks.bridge.browserGetSites.mockResolvedValue([
    { ...site, origin: 'https://zeta.example.test' },
    { ...site, origin: 'https://other.test' },
    { ...site, origin: 'https://alpha.example.test' },
  ]);
  await mount();

  expect(mocks.bridge.browserGetSites).toHaveBeenCalledExactlyOnceWith();
  expect([...host.querySelectorAll('button .browser-sites-origin')].map(entry => entry.textContent)).toEqual([
    'https://alpha.example.test',
    'https://other.test',
    'https://zeta.example.test',
  ]);

  const search = host.querySelector<HTMLInputElement>('input[type="search"][aria-label="browser.sites.search"]')!;
  search.value = '  EXAMPLE.TEST  ';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await nextTick();
  expect([...host.querySelectorAll('button .browser-sites-origin')].map(entry => entry.textContent)).toEqual([
    'https://alpha.example.test',
    'https://zeta.example.test',
  ]);

  search.value = '';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await nextTick();
  expect([...host.querySelectorAll('button .browser-sites-origin')].map(entry => entry.textContent)).toEqual([
    'https://alpha.example.test',
    'https://other.test',
    'https://zeta.example.test',
  ]);
  expect(mocks.bridge.browserGetSites).toHaveBeenCalledTimes(1);
});

it('opens a listed site with its origin heading and stored notification and location settings', async () => {
  await mount();
  siteEntry(site.origin).click();
  await nextTick();

  expect(host.querySelector('h3')?.textContent).toBe(site.origin);
  expect(permission('notifications').textContent?.trim()).toBe('browser.sites.states.allow');
  expect(permission('location').textContent?.trim()).toBe('browser.sites.states.block');
  expect(mocks.bridge.browserSetSitePermission).not.toHaveBeenCalled();
});

it('saves Ask for Location once and renders the returned site in the detail view and list entry', async () => {
  mocks.bridge.browserSetSitePermission.mockResolvedValue({
    ...site,
    permissions: { ...site.permissions, location: 'ask', camera: 'allow' },
    cookieCount: 7,
  });
  await mount();
  siteEntry(site.origin).click();
  await nextTick();

  await chooseAskForLocation();

  expect(mocks.bridge.browserSetSitePermission).toHaveBeenCalledExactlyOnceWith(site.origin, 'location', 'ask');
  expect(permission('location').textContent?.trim()).toBe('browser.sites.states.ask');
  expect(permission('notifications').textContent?.trim()).toBe('browser.sites.states.allow');
  expect(permission('camera').textContent?.trim()).toBe('browser.sites.states.allow');
  expect(host.textContent).toContain('browser.sites.cookies:{"count":7}');

  button('browser.sites.backToList').click();
  await nextTick();
  const entry = siteEntry(site.origin);
  expect(entry.textContent).toContain(site.origin);
  expect(entry.textContent).toContain('browser.sites.cookies:{"count":7}');
  entry.click();
  await nextTick();
  expect(host.querySelector('h3')?.textContent).toBe(site.origin);
  expect(permission('location').textContent?.trim()).toBe('browser.sites.states.ask');
  expect(permission('camera').textContent?.trim()).toBe('browser.sites.states.allow');
  expect(mocks.bridge.browserGetSites).toHaveBeenCalledTimes(1);
  expect(mocks.bridge.browserSetSitePermission).toHaveBeenCalledTimes(1);
});

it('shows a failed permission save and keeps the selected site settings', async () => {
  mocks.bridge.browserSetSitePermission.mockRejectedValue(new Error('Permission save failed'));
  await mount();
  siteEntry(site.origin).click();
  await nextTick();

  await chooseAskForLocation();

  expect(mocks.bridge.browserSetSitePermission).toHaveBeenCalledExactlyOnceWith(site.origin, 'location', 'ask');
  expect(host.querySelector('[role="status"]')?.textContent).toBe('browser.sites.failed');
  expect(host.querySelector('h3')?.textContent).toBe(site.origin);
  expect(permission('notifications').textContent?.trim()).toBe('browser.sites.states.allow');
  expect(permission('location').textContent?.trim()).toBe('browser.sites.states.block');
  expect(host.textContent).toContain('browser.sites.cookies:{"count":3}');
});
