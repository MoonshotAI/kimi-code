// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import BrowserSitesPanel from '../../src/renderer/components/browser/BrowserSitesPanel.vue';
import ConfirmDialogHost from '../../src/renderer/features/dialogs/ConfirmDialogHost.vue';
import { useConfirmDialog } from '../../src/renderer/client/composables/useConfirmDialog';
import type { NativeBrowserBridge } from '../../src/renderer/lib/nativeBrowser';
import type { BrowserSiteInfo } from '../../src/shared/browser-sites';

const mocks = vi.hoisted(() => ({
  bridge: {
    browserGetSites: vi.fn<NativeBrowserBridge['browserGetSites']>(),
    browserSetSitePermission: vi.fn<NativeBrowserBridge['browserSetSitePermission']>(),
    browserSetSiteAutoplay: vi.fn<NativeBrowserBridge['browserSetSiteAutoplay']>(),
    browserSetSiteSound: vi.fn<NativeBrowserBridge['browserSetSiteSound']>(),
    browserClearSiteData: vi.fn<NativeBrowserBridge['browserClearSiteData']>(),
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
  useConfirmDialog().settle(false);
  app?.unmount();
  app = undefined;
  host.remove();
  document.body.innerHTML = '';
});

async function mount(): Promise<void> {
  app = createApp({ render: () => [h(BrowserSitesPanel), h(ConfirmDialogHost)] });
  app.mount(host);
  await mocks.bridge.browserGetSites.mock.results[0]?.value;
  await nextTick();
}

function button(text: string, root: ParentNode = host): HTMLButtonElement {
  const match = [...root.querySelectorAll<HTMLButtonElement>('button')].find(entry => entry.textContent?.trim() === text);
  if (match === undefined) throw new Error(`Missing button: ${text}`);
  return match;
}

function confirmDialog(): HTMLElement {
  const match = document.querySelector<HTMLElement>('[role="dialog"]');
  if (match === null) throw new Error('Missing confirm dialog');
  return match;
}

function siteEntry(origin: string): HTMLElement {
  const match = [...host.querySelectorAll<HTMLElement>('.settings-row')].find(entry => entry.querySelector('.browser-sites-origin')?.textContent === origin);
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
  expect([...host.querySelectorAll('.browser-sites-origin')].map(entry => entry.textContent)).toEqual([
    'https://alpha.example.test',
    'https://other.test',
    'https://zeta.example.test',
  ]);

  const search = host.querySelector<HTMLInputElement>('input[type="search"][aria-label="browser.sites.search"]')!;
  search.value = '  EXAMPLE.TEST  ';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await nextTick();
  expect([...host.querySelectorAll('.browser-sites-origin')].map(entry => entry.textContent)).toEqual([
    'https://alpha.example.test',
    'https://zeta.example.test',
  ]);

  search.value = '';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await nextTick();
  expect([...host.querySelectorAll('.browser-sites-origin')].map(entry => entry.textContent)).toEqual([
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

  button('browser.sites.title').click();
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

describe('settings of one site', () => {
  const other: BrowserSiteInfo = { origin: 'https://other.test', lastVisitedAt: 0, permissions: {}, cookieCount: 5 };

  beforeEach(async () => {
    mocks.bridge.browserGetSites.mockResolvedValue([other, site]);
    await mount();
    siteEntry(site.origin).click();
    await nextTick();
  });

  const setting = (name: 'autoplay' | 'sound'): HTMLButtonElement => {
    const match = host.querySelector<HTMLButtonElement>(`[role="combobox"][aria-label="browser.sites.${name}"]`);
    if (match === null) throw new Error(`Missing setting: ${name}`);
    return match;
  };
  const choose = async (name: 'autoplay' | 'sound', option: string): Promise<void> => {
    setting(name).click();
    await nextTick();
    button(option, document.querySelector('[role="listbox"]')!).click();
    await nextTick();
    await nextTick();
  };

  it('blocks autoplay for the opened site only', async () => {
    mocks.bridge.browserSetSiteAutoplay.mockResolvedValue({ ...site, autoplay: 'block' });
    await choose('autoplay', 'browser.sites.autoplayStates.block');

    expect(mocks.bridge.browserSetSiteAutoplay).toHaveBeenCalledExactlyOnceWith(site.origin, 'block');
    expect(setting('autoplay').textContent?.trim()).toBe('browser.sites.autoplayStates.block');
  });

  it('mutes the opened site and keeps the old setting when saving fails', async () => {
    mocks.bridge.browserSetSiteSound.mockResolvedValueOnce({ ...site, sound: 'muted' });
    await choose('sound', 'browser.sites.soundStates.muted');
    expect(mocks.bridge.browserSetSiteSound).toHaveBeenCalledExactlyOnceWith(site.origin, 'muted');
    expect(setting('sound').textContent?.trim()).toBe('browser.sites.soundStates.muted');

    mocks.bridge.browserSetSiteSound.mockRejectedValueOnce(new Error('Not saved'));
    await choose('sound', 'browser.sites.soundStates.on');
    expect(host.querySelector('[role="status"]')?.textContent).toBe('browser.sites.failed');
    expect(setting('sound').textContent?.trim()).toBe('browser.sites.soundStates.muted');
  });

  it('deletes the data of the opened site only after the user confirms in a dialog', async () => {
    mocks.bridge.browserClearSiteData.mockResolvedValue({ ...site, cookieCount: 0 });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    button('browser.sites.deleteData').click();
    await nextTick();
    expect(confirmDialog().textContent).toContain(`browser.sites.clearMessage:${JSON.stringify({ origin: site.origin })}`);
    expect(mocks.bridge.browserClearSiteData).not.toHaveBeenCalled();
    button('common.cancel', confirmDialog()).click();
    await nextTick();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.bridge.browserClearSiteData).not.toHaveBeenCalled();
    expect(host.textContent).toContain('browser.sites.cookies:{"count":3}');

    button('browser.sites.deleteData').click();
    await nextTick();
    button('browser.sites.deleteData', confirmDialog()).click();
    await vi.waitFor(() => expect(host.textContent).toContain('browser.sites.cookies:{"count":0}'));
    expect(mocks.bridge.browserClearSiteData).toHaveBeenCalledExactlyOnceWith(site.origin);
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    button('browser.sites.title').click();
    await nextTick();
    expect(siteEntry(site.origin).textContent).toContain('{"count":0}');
    expect(siteEntry(other.origin).textContent).toContain('{"count":5}');
  });
});
