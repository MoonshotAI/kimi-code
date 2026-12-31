// @vitest-environment jsdom
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, reactive } from 'vue';
import type { BrowserDownloadItem } from '../../src/shared/browser-data';
import type { BrowserDeviceModeRequest, BrowserDeviceState } from '../../src/shared/browser-device';
import { EMPTY_BROWSER_STATE, type BrowserState } from '../../src/shared/browser';
import { BROWSER_SITE_PERMISSIONS, type BrowserSiteInfo } from '../../src/shared/browser-sites';
import { cleanup, press, render, screen, settle, textOf, typeInto, within } from './features/helpers/dom';
import { overlayWindow } from './panelOverlayWindow';

const native = vi.hoisted(() => ({ browser: null as unknown }));

vi.mock('../../src/renderer/lib/nativeBrowser', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/lib/nativeBrowser')>()),
  getNativeBrowserBridge: () => native.browser,
}));

import PanelBrowserTab from '../../src/renderer/components/browser/PanelBrowserTab.vue';
import { ComposerBrowserReferenceHostKey, ConfirmDialogHost } from '../../src/renderer/features';

const GUIDE = 'https://docs.example/guide';

function browserHost(initial: Partial<BrowserState>) {
  let state: BrowserState = { ...EMPTY_BROWSER_STATE, ...initial };
  const watchers = new Set<(browserId: string, state: BrowserState) => void>();
  const downloadWatchers = new Set<(downloads: BrowserDownloadItem[]) => void>();
  const become = (next: Partial<BrowserState>) => {
    state = { ...state, ...next };
    return Promise.resolve(state);
  };
  const site: BrowserSiteInfo = {
    origin: 'https://docs.example',
    cookieCount: 3,
    permissions: {},
  } as BrowserSiteInfo;
  return {
    getBrowserState: vi.fn(async () => state),
    onBrowserState: (cb: (browserId: string, state: BrowserState) => void) => {
      watchers.add(cb);
      return () => { watchers.delete(cb); };
    },
    browserNavigate: vi.fn((_id: string, url: string) => become({ url, title: url, canGoBack: true, error: undefined })),
    browserBack: vi.fn(() => become({ url: 'https://docs.example/start', canGoBack: false, canGoForward: true })),
    browserForward: vi.fn(() => become({ url: GUIDE, canGoBack: true, canGoForward: false })),
    browserReload: vi.fn(() => become({ loading: true })),
    browserFind: vi.fn(async () => {}),
    browserStopFind: vi.fn(async () => {}),
    browserPrint: vi.fn(async () => {}),
    browserZoom: vi.fn((_id: string, change: 'in' | 'out' | 'reset') => {
      const zoom = state.zoomFactor ?? 1;
      return become({ zoomFactor: change === 'reset' ? 1 : change === 'in' ? zoom + 0.25 : zoom - 0.25 });
    }),
    browserSetDeviceMode: vi.fn((_id: string, request: BrowserDeviceModeRequest) => become({ device: request.enabled ? device(request as Partial<BrowserDeviceState>) : undefined })),
    browserCaptureScreenshot: vi.fn(async () => {}),
    browserSetFocusEmulation: vi.fn((_id: string, emulateFocus: boolean) => become({ emulateFocus })),
    browserClearData: vi.fn(() => become({ url: '', title: '' })),
    browserTabCommand: vi.fn((req: { action: string }) => {
      if (req.action === 'mute' || req.action === 'unmute') {
        return become({ muted: req.action === 'mute' });
      }
      return Promise.resolve(state);
    }),
    browserFocusChrome: vi.fn(async () => {}),
    browserSetOccluded: vi.fn(async () => {}),
    browserSetVisible: vi.fn(),
    browserSetBounds: vi.fn(),
    browserGetData: vi.fn(async () => ({ history: [], downloads: [] })),
    browserGetDownloads: vi.fn(async (): Promise<BrowserDownloadItem[]> => []),
    browserWatchDownloads: vi.fn(),
    browserOpenDownload: vi.fn(async () => true),
    onBrowserDownloads: (cb: (downloads: BrowserDownloadItem[]) => void) => {
      downloadWatchers.add(cb);
      return () => { downloadWatchers.delete(cb); };
    },
    browserGetSite: vi.fn(async () => site),
    browserGetSystemPermissionStates: vi.fn(async (): Promise<string[]> => []),
    browserSetSitePermission: vi.fn(async (_origin: string, permission: string, setting: string) => ({ ...site, permissions: { [permission]: setting } }) as BrowserSiteInfo),
    pageChanges: async (next: Partial<BrowserState>, browserId = 'page') => {
      void become(next);
      for (const cb of watchers) cb(browserId, state);
      await settle();
    },
    downloadsChange: async (downloads: BrowserDownloadItem[]) => {
      for (const cb of downloadWatchers) cb(downloads);
      await settle();
    },
  };
}

function device(request: Partial<BrowserDeviceState>): BrowserDeviceState {
  return {
    profileId: 'responsive', orientation: 'portrait', width: 393, height: 852, scaleMode: 'fit',
    requestedScale: 1, displayScale: 0.5, maxDisplayScale: 0.6, ...request,
  } as BrowserDeviceState;
}

let overlay: ReturnType<typeof overlayWindow>;
let host: ReturnType<typeof browserHost>;
let exposed: { focusAddress: () => Promise<void>; navigateTo: (url: string) => Promise<void> };
const events = { openSettings: vi.fn(), toggleExpanded: vi.fn(), titleChange: vi.fn() };
const shown = reactive({ active: true, occluded: false });

async function open(initial: Partial<BrowserState> = { url: GUIDE, title: 'Guide' }, annotation?: { beginPick: (id: string) => Promise<void>; cancelPick: (id: string) => void; isPicking: (id: string) => boolean }): Promise<void> {
  host = browserHost(initial);
  native.browser = host;
  render(defineComponent({
    setup: () => () => [
      h(PanelBrowserTab, {
        ref: (instance: unknown) => { exposed = instance as typeof exposed; },
        browserId: 'page',
        active: shown.active,
        occluded: shown.occluded,
        onOpenSettings: events.openSettings,
        onTitleChange: events.titleChange,
      }),
      h(ConfirmDialogHost),
    ],
  }), {}, annotation === undefined ? {} : { provide: [[ComposerBrowserReferenceHostKey as never, annotation]] });
  await settle();
}

const address = () => screen.getByLabel('Web address') as HTMLInputElement;
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

async function click(target: HTMLElement): Promise<void> {
  target.focus();
  target.click();
  await settle();
}

async function menu(label: string): Promise<void> {
  await click(button('Browser menu'));
  await overlay.pick(label);
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly changed: () => void) {}
    observe(): void { this.changed(); }
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  overlay = overlayWindow();
  vi.stubGlobal('kimiDesktop', overlay.bridge);
  shown.active = true;
  shown.occluded = false;
  for (const listener of Object.values(events)) listener.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('going to a page', () => {
  it('opens the typed address and follows the page from there', async () => {
    await open({});
    expect(button('Back').disabled).toBe(true);
    expect(button('Reload').disabled).toBe(true);

    address().focus();
    typeInto(address(), 'docs.example/guide');
    await settle();
    press(address(), 'Enter');
    await settle();
    expect(host.browserNavigate).toHaveBeenCalledExactlyOnceWith('page', 'docs.example/guide');

    address().blur();
    await host.pageChanges({ url: GUIDE, title: 'Guide' });
    expect(address().value).toBe(GUIDE);
    expect(events.titleChange).toHaveBeenLastCalledWith('Guide');
    await host.pageChanges({ url: 'https://other.example/', title: 'Another tab' }, 'other-page');
    expect(address().value).toBe(GUIDE);
  });

  it('says an address is not valid until a valid one is entered', async () => {
    await open();
    host.browserNavigate.mockRejectedValueOnce(new Error('ERR_INVALID_URL'));

    await exposed.navigateTo('http://');
    await settle();
    expect(textOf(screen.getByRole('alert'))).toBe('Enter a valid web address');

    const loaded = deferred<BrowserState>();
    host.browserNavigate.mockReturnValueOnce(loaded.promise);
    const going = exposed.navigateTo('https://news.example/');
    await settle();
    expect(host.browserNavigate.mock.calls).toEqual([['page', 'http://'], ['page', 'https://news.example/']]);
    expect(screen.queryByRole('alert')).toBeNull();
    loaded.resolve({ ...EMPTY_BROWSER_STATE, url: 'https://news.example/' });
    await going;
    expect(screen.queryByRole('alert')).toBeNull();
    expect(address().value).toBe('https://news.example/');
  });

  it('goes nowhere on a blank address', async () => {
    await open({});
    await exposed.navigateTo('   ');
    expect(host.browserNavigate).not.toHaveBeenCalled();
  });

  it('puts the address of the page back when the reader leaves a half-typed one', async () => {
    await open();
    address().focus();
    typeInto(address(), 'https://half');
    await settle();
    await host.pageChanges({ title: 'Guide, updated' });
    expect(address().value).toBe('https://half');

    button('Browser menu').focus();
    await settle();
    expect(address().value).toBe(GUIDE);
  });

  it('walks back and forward and reloads', async () => {
    await open({ url: GUIDE, canGoBack: true });

    await click(button('Back'));
    expect(address().value).toBe('https://docs.example/start');
    expect(button('Back').disabled).toBe(true);
    await click(button('Forward'));
    expect(address().value).toBe(GUIDE);
    expect(button('Forward').disabled).toBe(true);
    await click(button('Reload'));
    expect(host.browserReload).toHaveBeenCalledExactlyOnceWith('page');
    expect(screen.getByRole('progressbar')).toBeTruthy();
  });

  it('explains why a page did not load and tries the same address again', async () => {
    await open({ url: GUIDE, error: 'The server took too long to answer' });
    const problem = screen.getByRole('alert');
    expect(textOf(problem)).toContain("Page couldn't load");
    expect(textOf(problem)).toContain('The server took too long to answer');

    await click(within(problem).getByRole('button', { name: 'Retry' }));

    expect(host.browserNavigate).toHaveBeenCalledExactlyOnceWith('page', GUIDE);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('takes the keyboard to the address only while the page is on screen', async () => {
    await open();
    await exposed.focusAddress();
    expect(document.activeElement).toBe(address());
    address().setSelectionRange(3, 3);
    await exposed.focusAddress();
    expect([address().selectionStart, address().selectionEnd]).toEqual([0, GUIDE.length]);

    address().blur();
    shown.occluded = true;
    await settle();
    await exposed.focusAddress();
    expect(document.activeElement).not.toBe(address());
  });
});

it('closes the suggested pages when the keyboard moves on from the address', async () => {
  await open();
  host.browserGetData.mockResolvedValue({ history: [{ id: 'h1', url: `${GUIDE}/install`, title: 'Install', visitedAt: 1 }], downloads: [] } as never);
  address().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  address().focus();
  await settle(8);
  expect(overlay.labels()).toEqual(['Install']);

  button('Browser menu').focus();
  await settle();
  expect(overlay.shown.menu).toBeNull();
});

describe('the browser menu', () => {
  it('has only the browser wide entries before a page is open', async () => {
    await open({});
    await click(button('Browser menu'));

    expect(overlay.disabled()).toEqual(['Find in page', 'Print', 'Show device toolbar', 'Keep the page focused', 'Take a screenshot']);
    expect(overlay.labels()).toEqual(expect.arrayContaining(['Downloads', 'Clear browsing data']));
    expect(zoom()).toMatchObject({ value: '100%', decreaseDisabled: true, increaseDisabled: true, resetDisabled: true });
  });

  it('closes on a second press of its button', async () => {
    await open();
    await click(button('Browser menu'));
    expect(button('Browser menu').getAttribute('aria-expanded')).toBe('true');
    await click(button('Browser menu'));
    expect(button('Browser menu').getAttribute('aria-expanded')).toBe('false');
    expect(overlay.shown.menu).toBeNull();
  });

  it('changes the zoom in steps while staying open and stops at the limits', async () => {
    await open();
    await click(button('Browser menu'));
    expect(zoom()).toMatchObject({ value: '100%', decreaseDisabled: false, increaseDisabled: false, resetDisabled: true });

    await overlay.choose(zoom().increaseAction, true);
    expect(zoom()).toMatchObject({ value: '125%', resetDisabled: false });
    await overlay.choose(zoom().resetAction, true);
    expect(zoom()).toMatchObject({ value: '100%', resetDisabled: true });
    await overlay.choose(zoom().decreaseAction, true);
    expect(zoom()).toMatchObject({ value: '75%' });
    expect(host.browserZoom.mock.calls).toEqual([['page', 'in'], ['page', 'reset'], ['page', 'out']]);

    await overlay.choose(zoom().decreaseAction, true);
    await overlay.choose(zoom().decreaseAction, true);
    expect(zoom()).toMatchObject({ value: '25%', decreaseDisabled: true, increaseDisabled: false });
  });

  it.each([
    { label: 'Print', called: () => host.browserPrint },
    { label: 'Take a screenshot', called: () => host.browserCaptureScreenshot },
  ])('"$label" acts on this page', async ({ label, called }) => {
    await open();
    await menu(label);
    expect(called()).toHaveBeenCalledExactlyOnceWith('page');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows why an action did not work', async () => {
    await open();
    host.browserPrint.mockRejectedValueOnce(new Error('No printer is set up'));
    await menu('Print');
    expect(textOf(screen.getByRole('alert'))).toBe('No printer is set up');
  });

  it('keeps the page focused until it is switched off again', async () => {
    await open();
    await menu('Keep the page focused');
    await click(button('Browser menu'));
    expect(overlay.selected()).toEqual(['Keep the page focused']);
    await overlay.pick('Keep the page focused');
    await click(button('Browser menu'));

    expect(overlay.selected()).toEqual([]);
    expect(host.browserSetFocusEmulation.mock.calls).toEqual([['page', true], ['page', false]]);
  });

  it.each([
    { label: 'Downloads', section: 'downloads' },
    { label: 'History', section: 'history' },
    { label: 'Browser settings', section: 'settings' },
  ])('"$label" opens that part of the settings', async ({ label, section }) => {
    await open();
    await menu(label);
    expect(events.openSettings).toHaveBeenCalledExactlyOnceWith(section);
  });

  it('clears browsing data only after a yes', async () => {
    await open();
    await menu('Clear browsing data');
    const question = screen.getByRole('dialog');
    expect(textOf(question)).toContain('Cookies, sign-in status, and cached browser data will be deleted');
    await click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(host.browserClearData).not.toHaveBeenCalled();
    expect(address().value).toBe(GUIDE);

    await menu('Clear browsing data');
    await click(screen.getByRole('button', { name: 'Clear' }));
    expect(host.browserClearData).toHaveBeenCalledExactlyOnceWith('page');
    expect(address().value).toBe('');
  });
});

const zoom = () => overlay.shown.menu!.items.flatMap(item => (item.kind === 'zoom' ? [item] : []))[0]!;

describe('finding text in the page', () => {
  const field = () => screen.getByRole('textbox', { name: 'Find in page' }) as HTMLInputElement;

  it('searches while typing and walks through the matches', async () => {
    await open();
    await menu('Find in page');
    expect(document.activeElement).toBe(field());
    expect(button('Next match').disabled).toBe(true);
    expect(button('Previous match').disabled).toBe(true);
    field().closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(host.browserFind).not.toHaveBeenCalled();

    typeInto(field(), 'kimi');
    await settle();
    expect(host.browserFind).toHaveBeenLastCalledWith('page', 'kimi', { forward: true, findNext: false });
    await click(button('Next match'));
    expect(host.browserFind).toHaveBeenLastCalledWith('page', 'kimi', { forward: true, findNext: true });
    await click(button('Previous match'));
    expect(host.browserFind).toHaveBeenLastCalledWith('page', 'kimi', { forward: false, findNext: true });
    field().closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(host.browserFind).toHaveBeenLastCalledWith('page', 'kimi', { forward: true, findNext: true });
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(host.browserFind).toHaveBeenLastCalledWith('page', 'kimi', { forward: false, findNext: true });
    expect(host.browserFind).toHaveBeenCalledTimes(5);
  });

  it('drops the marks when the text is emptied or the bar is closed, and remembers the text', async () => {
    await open();
    await menu('Find in page');
    typeInto(field(), 'kimi');
    await settle();
    typeInto(field(), '');
    await settle();
    expect(host.browserStopFind).toHaveBeenCalledOnce();

    typeInto(field(), 'code');
    await settle();
    await click(button('Close find'));
    expect(screen.queryByRole('textbox', { name: 'Find in page' })).toBeNull();
    expect(host.browserStopFind).toHaveBeenCalledTimes(2);

    host.browserFind.mockClear();
    await menu('Find in page');
    expect(field().value).toBe('code');
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 4]);
    expect(host.browserFind).toHaveBeenCalledExactlyOnceWith('page', 'code', { forward: true, findNext: false });
  });
});

describe('trying other screen sizes', () => {
  const lastRequest = () => host.browserSetDeviceMode.mock.lastCall?.[1];

  it('switches a phone sized view on and off', async () => {
    await open();
    await menu('Show device toolbar');
    expect(lastRequest()).toEqual({ enabled: true, profileId: 'responsive', orientation: 'portrait', width: 393, height: 852, scaleMode: 'fit' });
    expect((screen.getByLabel('Viewport width') as HTMLInputElement).value).toBe('393');

    await click(button('Browser menu'));
    expect(overlay.selected()).toEqual(['Hide device toolbar']);
    await overlay.pick('Hide device toolbar');
    expect(lastRequest()).toEqual({ enabled: false });
    expect(screen.queryAllByLabel('Viewport width')).toEqual([]);
  });

  it('switches to a named device and back to a chosen scale', async () => {
    await open({ url: GUIDE, device: device({}) });

    await click(button('Responsive'));
    expect(overlay.selected()).toEqual(['Responsive']);
    await overlay.pick('iPhone SE');
    expect(lastRequest()).toMatchObject({ enabled: true, profileId: 'iphone-se', orientation: 'portrait', scaleMode: 'fit' });
    await click(button('iPhone SE'));
    expect(overlay.selected()).toEqual(['iPhone SE']);
    await click(button('iPhone SE'));

    await click(button('Display scale'));
    expect(overlay.labels()).toEqual(['Fit to window', '100%', '75%', '50%', '25%']);
    expect(overlay.disabled()).toEqual(['100%', '75%']);
    expect(overlay.selected()).toEqual(['Fit to window']);
    await overlay.pick('50%');
    expect(lastRequest()).toMatchObject({ profileId: 'iphone-se', scaleMode: 'fixed', scale: 0.5 });
    await click(button('Display scale'));
    await overlay.pick('Fit to window');
    expect(lastRequest()).toMatchObject({ profileId: 'iphone-se', scaleMode: 'fit' });
  });

  it('remembers the background behind the page for the next tab', async () => {
    await open({ url: GUIDE, device: device({}) });
    await click(button('Background'));
    expect(overlay.selected()).toEqual(['Follow theme']);
    await overlay.pick('Dark background');
    cleanup();

    await open({ url: GUIDE, device: device({}) });
    await click(button('Background'));
    expect(overlay.selected()).toEqual(['Dark background']);
    await overlay.pick('Follow theme');
    await click(button('Background'));
    expect(overlay.selected()).toEqual(['Follow theme']);
  });

  it.each([
    { handle: 'Drag to resize page width', key: 'ArrowRight', shift: false, size: { width: 394, height: 852 } },
    { handle: 'Drag to resize page width', key: 'ArrowLeft', shift: true, size: { width: 383, height: 852 } },
    { handle: 'Drag to resize page height', key: 'ArrowDown', shift: false, size: { width: 393, height: 853 } },
    { handle: 'Drag to resize page height', key: 'ArrowUp', shift: true, size: { width: 393, height: 842 } },
    { handle: 'Drag to resize page width and height', key: 'ArrowUp', shift: false, size: { width: 393, height: 851 } },
  ])('resizes with $key on "$handle" (Shift: $shift)', async ({ handle, key, shift, size }) => {
    await open({ url: GUIDE, device: device({}) });
    expect(button(handle).dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: shift, bubbles: true, cancelable: true }))).toBe(false);
    await settle();
    expect(lastRequest()).toMatchObject({ profileId: 'responsive', ...size });
    expect(press(button(handle), 'Home').defaultPrevented).toBe(false);
    await settle();
    expect(host.browserSetDeviceMode).toHaveBeenCalledOnce();
  });

  it.each([
    { handle: 'Drag to resize page width', width: 473, height: 852 },
    { handle: 'Drag to resize page height', width: 393, height: 812 },
    { handle: 'Drag to resize page width and height', width: 473, height: 812 },
  ])('follows the pointer on "$handle" until it is released', async ({ handle, width, height }) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
    await open({ url: GUIDE, device: device({}) });
    const grip = button(handle);
    grip.setPointerCapture = vi.fn();
    grip.hasPointerCapture = () => true;
    grip.releasePointerCapture = vi.fn();
    expect(grip.parentElement!.style).toMatchObject({ left: '351px', top: '237px', width: '197px', height: '426px' });
    const pointer = async (type: string, x: number, y: number, init: PointerEventInit = {}) => {
      const { pointerId = 7, ...mouse } = init;
      const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, ...mouse });
      grip.dispatchEvent(Object.assign(event, { pointerId }));
      await settle();
      return event;
    };

    await pointer('pointerdown', 200, 300, { button: 2 });
    await pointer('pointermove', 220, 290);
    expect(host.browserSetDeviceMode).not.toHaveBeenCalled();

    expect((await pointer('pointerdown', 200, 300)).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(grip);
    expect(grip.setPointerCapture).toHaveBeenCalledExactlyOnceWith(7);
    await pointer('pointermove', 220, 290, { pointerId: 8 });
    expect(host.browserSetDeviceMode).not.toHaveBeenCalled();
    await pointer('pointermove', 220, 290);
    expect(lastRequest()).toMatchObject({ width, height });
    await pointer('pointerup', 220, 290);
    await pointer('pointermove', 400, 400);
    expect(host.browserSetDeviceMode).toHaveBeenCalledOnce();
    expect(grip.releasePointerCapture).toHaveBeenCalledWith(7);
  });

  it('sends only the newest size once a slow resize is done', async () => {
    await open({ url: GUIDE, device: device({}) });
    const slow = deferred<BrowserState>();
    host.browserSetDeviceMode.mockReturnValueOnce(slow.promise);
    const grip = button('Drag to resize page width');
    press(grip, 'ArrowRight');
    await settle();
    press(grip, 'ArrowRight');
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(host.browserSetDeviceMode).toHaveBeenCalledOnce();

    slow.resolve({ ...EMPTY_BROWSER_STATE, url: GUIDE, device: device({ width: 394 }) });
    await settle(8);
    const widths = () => host.browserSetDeviceMode.mock.calls.map(([, request]) => (request as { width?: number }).width);
    expect(widths()).toEqual([394, 403]);
    press(grip, 'ArrowRight');
    await settle();
    expect(widths()).toEqual([394, 403, 404]);
  });

  it('hides the toolbar only after a slow resize is over, also when that one failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open({ url: GUIDE, device: device({}) });
    const slow = deferred<BrowserState>();
    host.browserSetDeviceMode.mockReturnValueOnce(slow.promise);
    press(button('Drag to resize page width'), 'ArrowRight');
    await settle();
    await menu('Hide device toolbar');
    expect(host.browserSetDeviceMode).toHaveBeenCalledOnce();

    slow.reject(new Error('page crashed'));
    await settle(8);
    expect(lastRequest()).toEqual({ enabled: false });
    expect(screen.queryAllByLabel('Viewport width')).toEqual([]);
  });

  it('sends no further size for a tab that was closed during a slow resize', async () => {
    await open({ url: GUIDE, device: device({}) });
    const slow = deferred<BrowserState>();
    host.browserSetDeviceMode.mockReturnValueOnce(slow.promise);
    press(button('Drag to resize page width'), 'ArrowRight');
    await settle();
    press(button('Drag to resize page width'), 'ArrowRight');
    cleanup();
    slow.resolve({ ...EMPTY_BROWSER_STATE, url: GUIDE, device: device({ width: 394 }) });
    await settle(8);
    expect(host.browserSetDeviceMode).toHaveBeenCalledOnce();
  });
});

describe('downloads', () => {
  const file = (id: string, patch: Partial<BrowserDownloadItem>): BrowserDownloadItem => ({
    id, url: `https://docs.example/${id}`, filename: `${id}.zip`, state: 'progressing', startedAt: Date.now(), receivedBytes: 40, totalBytes: 100, active: true, ...patch,
  });
  const actionsOf = (name: string) => overlay.items().find(item => item.label === name)?.actions ?? [];

  async function openDownloads(...downloads: BrowserDownloadItem[]): Promise<void> {
    await open();
    await host.downloadsChange(downloads);
    await click(button('Downloads'));
  }

  it.each([
    { state: 'running', patch: {}, offered: ['Pause', 'Cancel'], choose: 'Pause', sent: 'pause' },
    { state: 'running', patch: {}, offered: ['Pause', 'Cancel'], choose: 'Cancel', sent: 'cancel' },
    { state: 'paused', patch: { resumable: true }, offered: ['Resume', 'Cancel'], choose: 'Resume', sent: 'resume' },
    { state: 'broken', patch: { state: 'interrupted' as const, active: undefined }, offered: ['Retry'], choose: 'Retry', sent: 'retry' },
  ])('offers $offered for a $state download and "$choose" reaches that file', async ({ patch, offered, choose, sent }) => {
    await openDownloads(file('manual', patch), file('other', {}));
    const actions = actionsOf('manual.zip');
    expect(actions.map(action => action.label)).toEqual(offered);

    await overlay.pick('manual.zip');
    expect(host.browserOpenDownload).not.toHaveBeenCalled();
    await overlay.choose(actions.find(action => action.label === choose)!.id, true);
    expect(host.browserOpenDownload).toHaveBeenCalledExactlyOnceWith('manual', sent);
  });

  it('opens a finished file or its folder', async () => {
    await openDownloads(file('manual', { state: 'completed', receivedBytes: 100, active: undefined, savePath: 'finished.zip' }));
    const folder = actionsOf('manual.zip').find(action => action.label === 'Show in folder')!;
    await overlay.choose(folder.id);
    expect(host.browserOpenDownload).toHaveBeenLastCalledWith('manual', 'show');

    await click(button('Downloads'));
    await overlay.pick('manual.zip');
    expect(host.browserOpenDownload).toHaveBeenLastCalledWith('manual', 'open');
    expect(host.browserOpenDownload).toHaveBeenCalledTimes(2);
  });

  it('looks at the list again when the file is no longer there', async () => {
    await openDownloads(file('gone', { state: 'completed', receivedBytes: 100, active: undefined, savePath: 'finished.zip' }));
    host.browserOpenDownload.mockResolvedValueOnce(false);
    host.browserGetDownloads.mockClear();
    await overlay.pick('gone.zip');
    expect(host.browserGetDownloads).toHaveBeenCalledOnce();
  });

  it('shows a file that just finished for a moment, and longer once the reader pressed the button', async () => {
    await open();
    await host.downloadsChange([file('first', {}), file('second', {})]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = { state: 'completed' as const, receivedBytes: 100, active: undefined, savePath: 'finished.zip' };
    await host.downloadsChange([file('first', done), file('second', {})]);
    expect(overlay.labels()).toContain('first.zip');
    await vi.advanceTimersByTimeAsync(5000);
    expect(overlay.shown.menu).toBeNull();

    await host.downloadsChange([file('first', done), file('second', done)]);
    await click(button('Downloads'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(overlay.labels()).toContain('second.zip');
    await click(button('Downloads'));
    expect(overlay.shown.menu).toBeNull();
  });

  it('leads to the full list', async () => {
    await openDownloads(file('manual', { state: 'completed', receivedBytes: 100, active: undefined, savePath: 'finished.zip' }));
    const { items, footerStart } = overlay.shown.menu!;
    expect(items.slice(footerStart)).toEqual([{ kind: 'separator' }, expect.objectContaining({ label: 'See all downloads' })]);
    await overlay.pick('See all downloads');
    expect(events.openSettings).toHaveBeenCalledExactlyOnceWith('downloads');
    expect(host.browserOpenDownload).not.toHaveBeenCalled();
  });
});

describe('site permissions', () => {
  const choice = (id: string) => overlay.shown.menu!.items.flatMap(item => (item.kind === 'choices' && item.id === id ? [item] : []))[0]!;

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  });

  it('starts every permission on Ask and stores the reader\'s choice for this site', async () => {
    await open();
    await click(button('Site information'));
    expect(BROWSER_SITE_PERMISSIONS.map(permission => choice(permission).value)).toEqual(BROWSER_SITE_PERMISSIONS.map(permission => `${permission}.ask`));

    await overlay.choose('camera.block', true);

    expect(host.browserSetSitePermission).toHaveBeenCalledExactlyOnceWith('https://docs.example', 'camera', 'block');
    expect(choice('camera').value).toBe('camera.block');
    expect(choice('microphone').value).toBe('microphone.ask');
  });

  it('says so and keeps the old choice when it could not be stored', async () => {
    await open();
    await click(button('Site information'));
    host.browserSetSitePermission.mockRejectedValueOnce(new Error('disk full'));

    await overlay.choose('camera.block', true);

    expect(overlay.shown.menu!.items).toContainEqual(expect.objectContaining({ kind: 'note', label: 'Could not update site settings. Try again.' }));
    expect(choice('camera').value).toBe('camera.ask');

    await overlay.choose('camera.block', true);
    expect(overlay.shown.menu!.items).not.toContainEqual(expect.objectContaining({ kind: 'note', label: 'Could not update site settings. Try again.' }));
    expect(choice('camera').value).toBe('camera.block');
  });

  it('keep showing the site that is open now when an older choice is stored late', async () => {
    await open();
    await click(button('Site information'));
    const stored = deferred<BrowserSiteInfo>();
    host.browserSetSitePermission.mockReturnValueOnce(stored.promise);
    await overlay.choose('camera.block', true);
    await host.pageChanges({ url: 'https://news.example/' });
    host.browserGetSite.mockResolvedValue({ origin: 'https://news.example', cookieCount: 1, permissions: {} } as BrowserSiteInfo);
    await click(button('Site information'));

    stored.resolve({ origin: 'https://docs.example', cookieCount: 3, permissions: { camera: 'block' } } as BrowserSiteInfo);
    await settle(8);
    expect(overlay.shown.menu!.items[0]).toMatchObject({ label: 'https://news.example' });
    expect(choice('camera').value).toBe('camera.ask');
  });
});

describe('pointing at something in the page', () => {
  it.each([
    { picking: false, label: 'Annotate page', begun: [['page']], cancelled: [] },
    { picking: true, label: 'Cancel annotation', begun: [], cancelled: [['page']] },
  ])('offers "$label" when picking is $picking', async ({ picking, label, begun, cancelled }) => {
    const annotation = { beginPick: vi.fn(async () => {}), cancelPick: vi.fn(), isPicking: () => picking };
    await open({ url: GUIDE }, annotation);
    await click(button(label));
    expect(annotation.beginPick.mock.calls).toEqual(begun);
    expect(annotation.cancelPick.mock.calls).toEqual(cancelled);
  });
});

describe('toggling tab sound from the toolbar', () => {
  it('stays disabled on an empty tab and toggles between muted and audible for an open page', async () => {
    await open({ url: '', muted: true });
    expect(button('Unmute tab').disabled).toBe(true);
    cleanup();

    await open({ url: GUIDE, muted: true });
    expect(button('Unmute tab').disabled).toBe(false);

    await click(button('Unmute tab'));
    expect(host.browserTabCommand).toHaveBeenCalledExactlyOnceWith({
      browserId: 'page',
      action: 'unmute',
    });
    expect(button('Mute tab').disabled).toBe(false);

    await click(button('Mute tab'));
    expect(host.browserTabCommand).toHaveBeenLastCalledWith({
      browserId: 'page',
      action: 'mute',
    });
    expect(button('Unmute tab').disabled).toBe(false);
  });
});
