import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', async () => (await import('../helpers/electronApp')).electron);
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  redactUrlForLog: (url: string) => url,
}));

import { saveBrowserDownloadsAccess } from '../../../src/main/app/ui-state';
import { resetBrowserSitesForTest } from '../../../src/main/browser/browser-sites';
import type { KimiDesktopApi } from '../../../src/main/ipc/preload';
import type { BrowserPageDialog } from '../../../src/shared/browser-dialogs';
import type { BrowserPermissionRequest } from '../../../src/shared/browser-sites';
import { openInNewWindow, openMainWindow, openPage, pageShowing, startBrowserDesktop, viewOf } from '../helpers/browserDesktop';
import { desktop, electron, FakeWindow, type FakeContents, type FakeSession } from '../helpers/electronApp';

let page: KimiDesktopApi;
let userData: string;
let win: FakeWindow;
let browser: FakeSession;

beforeAll(() => {
  ({ page, userData } = startBrowserDesktop());
  browser = desktop.partition('persist:kimi-browser');
});
afterAll(() => { rmSync(userData, { recursive: true, force: true }); });
beforeEach(() => { win = openMainWindow(); });
afterEach(() => {
  win.destroy();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const savedSites = () => JSON.parse(readFileSync(join(userData, 'browser-sites.json'), 'utf8')) as Array<{ origin: string; permissions: Record<string, string> }>;

describe('a page asks for a permission', () => {
  it('shows each waiting question once and remembers the answer only for the site that asked', async () => {
    const shown: BrowserPermissionRequest[][] = [];
    const stop = page.onBrowserPermissionRequests(requests => { shown.push(requests); });
    const maps = await openPage(page, 'https://maps.example/route');
    const chat = await openPage(page, 'https://chat.example/room');

    const location = browser.ask(maps.contents, 'geolocation', { requestingUrl: 'https://maps.example/route' });
    const sameQuestion = browser.ask(maps.contents, 'geolocation', { requestingUrl: 'https://maps.example/route' });
    const call = browser.ask(chat.contents, 'media', { requestingUrl: 'https://chat.example/room', mediaTypes: ['video', 'audio'] });
    const waiting = await page.browserGetPermissionRequests();
    expect(waiting.map(({ browserId, origin, permissions }) => ({ browserId, origin, permissions }))).toEqual([
      { browserId: maps.tab, origin: 'https://maps.example', permissions: ['location'] },
      { browserId: chat.tab, origin: 'https://chat.example', permissions: ['camera', 'microphone'] },
    ]);
    expect(shown.at(-1)).toEqual(waiting);

    expect(await page.browserResolvePermissionRequest({ requestId: waiting[1]!.requestId, decision: 'block' })).toBe(true);
    expect(await call).toBe(false);
    expect(shown.at(-1)).toEqual([waiting[0]]);
    expect(await page.browserResolvePermissionRequest({ requestId: waiting[0]!.requestId, decision: 'allow-always' })).toBe(true);
    expect(await Promise.all([location, sameQuestion])).toEqual([true, true]);
    expect(await page.browserResolvePermissionRequest({ requestId: waiting[0]!.requestId, decision: 'block' })).toBe(false);
    expect(shown.at(-1)).toEqual([]);

    const answered = shown.length;
    expect(await browser.ask(maps.contents, 'geolocation', { requestingUrl: 'https://maps.example/' })).toBe(true);
    expect(await browser.ask(chat.contents, 'media', { requestingUrl: 'https://chat.example/', mediaTypes: ['video'] })).toBe(false);
    expect(browser.permissionCheck(maps.contents, 'geolocation', 'https://maps.example', {})).toBe(true);
    expect(browser.permissionCheck(chat.contents, 'geolocation', 'https://chat.example', {})).toBe(false);
    expect(shown).toHaveLength(answered);

    stop();
    const later = browser.ask(chat.contents, 'notifications', { requestingUrl: 'https://chat.example/' });
    expect(shown).toHaveLength(answered);
    chat.contents.close();
    expect(await later).toBe(false);

    for (const permission of ['camera', 'microphone'] as const) await page.browserSetSitePermission('https://chat.example', permission, 'ask');
    await page.browserSetSitePermission('https://maps.example', 'location', 'ask');
    const again = browser.ask(maps.contents, 'geolocation', { requestingUrl: 'https://maps.example/' });
    const [asked] = await page.browserGetPermissionRequests();
    expect(asked).toMatchObject({ origin: 'https://maps.example', permissions: ['location'] });
    await page.browserResolvePermissionRequest({ requestId: asked!.requestId, decision: 'allow-once' });
    expect(await again).toBe(true);
  });

  it('allows a request for this time only and asks again on the next one', async () => {
    const { contents } = await openPage(page, 'https://once.example/');
    const first = browser.ask(contents, 'notifications', { requestingUrl: 'https://once.example/' });
    const [request] = await page.browserGetPermissionRequests();
    await page.browserResolvePermissionRequest({ requestId: request!.requestId, decision: 'allow-once' });
    expect(await first).toBe(true);
    void browser.ask(contents, 'notifications', { requestingUrl: 'https://once.example/' });
    expect(await page.browserGetPermissionRequests()).toEqual([{ ...request, requestId: expect.not.stringMatching(request!.requestId) }]);
    expect((await page.browserGetSite('https://once.example/')).permissions).toEqual({});
  });

  it('answers the waiting question when the user changes that site in settings', async () => {
    const { contents } = await openPage(page, 'https://studio.example/');
    const asked = browser.ask(contents, 'media', { requestingUrl: 'https://studio.example/', mediaTypes: ['audio', 'video'] });
    await page.browserSetSitePermission('https://other.example', 'camera', 'block');
    await page.browserSetSitePermission('https://studio.example', 'camera', 'allow');
    expect(await page.browserGetPermissionRequests()).toHaveLength(1);
    expect(await page.browserSetSitePermission('https://studio.example/any/page', 'microphone', 'allow')).toMatchObject({
      origin: 'https://studio.example', permissions: { camera: 'allow', microphone: 'allow' },
    });
    expect(await asked).toBe(true);
    expect(await page.browserGetPermissionRequests()).toEqual([]);
    expect(savedSites().find(site => site.origin === 'https://studio.example')?.permissions).toEqual({ camera: 'allow', microphone: 'allow' });
  });
});

describe('site settings', () => {
  it('lists visited sites and sites that only left cookies, and clears one site without touching the others', async () => {
    const shop = await openPage(page, 'https://shop.example/cart');
    const shopWindow = await openInNewWindow(shop.contents, 'https://shop.example/help');
    const newsWindow = await openInNewWindow(shop.contents, 'https://news.example/popup');
    const news = await openPage(page, 'https://news.example/today');
    browser.cookieJar = [
      { name: 'cart', domain: 'shop.example', hostOnly: true, secure: true, path: '/cart' },
      { name: 'login', domain: '.shop.example', path: '' },
      { name: 'reader', domain: 'news.example', hostOnly: true, secure: true },
      { name: 'pixel', domain: '.ads.example' },
    ];
    await page.browserSetSitePermission('https://shop.example', 'notifications', 'block');
    const cookiesBySite = Object.fromEntries((await page.browserGetSites()).map(site => [site.origin, site.cookieCount]));
    expect(cookiesBySite).toMatchObject({ 'https://shop.example': 2, 'https://news.example': 1, 'https://ads.example': 1 });

    expect(await page.browserClearSiteData('https://shop.example/cart')).toMatchObject({ origin: 'https://shop.example', cookieCount: 0, permissions: { notifications: 'block' } });
    expect(browser.cookies.remove.mock.calls).toEqual([['https://shop.example/cart', 'cart'], ['http://shop.example/', 'login']]);
    expect(new Set(browser.clearStorageData.mock.calls.map(([options]) => (options as { origin: string }).origin))).toEqual(new Set(['https://shop.example']));
    expect((await page.browserGetSite('https://news.example')).cookieCount).toBe(1);
    expect([shopWindow.destroyed, newsWindow.destroyed]).toEqual([true, false]);
    expect((await page.getBrowserState(shop.tab)).url).toBe('https://shop.example/cart');
    expect(news.contents.destroyed).toBe(false);
  });

  it('keeps site choices after a restart and forgets plain visits when history is cleared', async () => {
    await openPage(page, 'https://visited.example/');
    await page.browserSetSiteSound('https://radio.example', 'on');
    await page.browserSetSiteAutoplay('https://video.example', 'block');
    await page.browserSetSitePermission('https://maps2.example', 'location', 'allow');
    resetBrowserSitesForTest();
    expect((await page.browserGetSites()).map(site => site.origin)).toEqual(expect.arrayContaining(['https://visited.example', 'https://radio.example', 'https://video.example', 'https://maps2.example']));

    expect((await page.browserClearHistory()).history).toEqual([]);
    const kept = await page.browserGetSites();
    expect(kept.map(site => site.origin)).not.toContain('https://visited.example');
    expect(kept).toEqual(expect.arrayContaining([
      expect.objectContaining({ origin: 'https://radio.example', sound: 'on' }),
      expect.objectContaining({ origin: 'https://video.example', autoplay: 'block' }),
      expect.objectContaining({ origin: 'https://maps2.example', permissions: { location: 'allow' } }),
    ]));
  });

  it('still lists the sites of the history when the file with the site choices is lost', async () => {
    await openPage(page, 'https://remembered.example/start');
    rmSync(join(userData, 'browser-sites.json'), { force: true });
    resetBrowserSitesForTest();
    const sites = await page.browserGetSites();
    const visited = (await page.browserGetData()).history.find(entry => entry.url === 'https://remembered.example/start')!.visitedAt;
    expect(sites).toContainEqual(expect.objectContaining({ origin: 'https://remembered.example', lastVisitedAt: visited, permissions: {} }));
  });

  it('turns sound on for one site in its tabs and windows and leaves other sites muted', async () => {
    const radio = await openPage(page, 'https://live.example/one');
    const popup = await openInNewWindow(radio.contents, 'https://live.example/player');
    const other = await openPage(page, 'https://quiet.example/');
    expect([radio.contents.audioMuted, other.contents.audioMuted, popup.webContents.audioMuted]).toEqual([true, true, true]);

    expect(await page.browserSetSiteSound('https://live.example/one', 'on')).toMatchObject({ origin: 'https://live.example', sound: 'on' });
    expect([radio.contents.audioMuted, other.contents.audioMuted, popup.webContents.audioMuted]).toEqual([false, true, false]);
    expect((await page.getBrowserState(radio.tab)).muted).toBe(false);

    await page.browserUpdatePreferences({ sound: 'on' });
    await page.browserSetSiteSound('https://live.example', 'muted');
    expect([radio.contents.audioMuted, other.contents.audioMuted, popup.webContents.audioMuted]).toEqual([true, false, true]);
    await page.browserUpdatePreferences({ sound: 'muted' });
  });

  it('reopens the pages of a site whose autoplay changed, with their history, and leaves other sites alone', async () => {
    const video = await openPage(page, 'https://tube.example/list');
    await page.browserNavigate(video.tab, 'https://tube.example/watch');
    const popup = await openInNewWindow(video.contents, 'https://tube.example/player');
    const other = await openPage(page, 'https://reader.example/');

    expect(await page.browserSetSiteAutoplay('https://tube.example', 'allow')).toMatchObject({ origin: 'https://tube.example', autoplay: 'allow' });
    await vi.waitFor(() => { expect(pageShowing('https://tube.example/watch')).not.toBe(video.contents); });
    const reopened = pageShowing('https://tube.example/watch');
    expect(viewOf(reopened).options.webPreferences?.autoplayPolicy).toBe('no-user-gesture-required');
    expect(popup.destroyed).toBe(true);
    await page.browserBack(video.tab);
    await vi.waitFor(() => {
      expect(reopened.url).toBe('https://tube.example/list');
      expect(FakeWindow.getAllWindows().filter(item => item.webContents.url === 'https://tube.example/player').map(item => item.options.webPreferences?.autoplayPolicy)).toEqual(['no-user-gesture-required']);
    });
    expect(other.contents.destroyed).toBe(false);
  });
});

it('shows pages the browser identity the user has set, at once and until it is taken back', async () => {
  await openPage(page, 'https://identity.example/');
  await page.browserUpdatePreferences({ customUserAgent: 'Acme/2.0' });
  await page.browserUpdatePreferences({ customUserAgent: 'Acme/3.0' });
  await page.browserUpdatePreferences({ customUserAgent: null });
  const { defaultUserAgent } = await page.browserGetData();
  expect(browser.setUserAgent.mock.calls.slice(-3)).toEqual([['Acme/2.0'], ['Acme/3.0'], [defaultUserAgent]]);
});

describe('system permission settings', () => {
  it.each([
    { platform: 'darwin', camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera' },
    { platform: 'win32', camera: 'ms-settings:privacy-webcam' },
  ])('names what $platform denies and opens the matching settings page', async ({ platform, camera }) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform as NodeJS.Platform);
    electron.systemPreferences.getMediaAccessStatus.mockImplementation(kind => kind === 'camera' ? 'denied' : 'granted');
    expect(await page.browserGetSystemPermissionStates()).toEqual(['camera']);
    electron.systemPreferences.getMediaAccessStatus.mockImplementation(kind => kind === 'camera' ? 'not-determined' : 'restricted');
    expect(await page.browserGetSystemPermissionStates()).toEqual(['microphone']);
    await page.browserOpenSystemPermissionSettings('camera');
    expect(electron.shell.openExternal.mock.calls).toEqual([[camera]]);
    await expect(page.browserOpenSystemPermissionSettings('location')).rejects.toThrow(`No system settings page for "location" on ${platform}`);
    expect(electron.shell.openExternal).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});

describe('download folder for the agent', () => {
  it('saves the folder the user picks and keeps the old one when the picker is cancelled', async () => {
    const downloads = join(userData, 'Downloads');
    mkdirSync(downloads, { recursive: true });
    saveBrowserDownloadsAccess('denied');
    expect((await page.browserGetData()).agentDownloads).toMatchObject({ access: 'denied' });
    expect((await page.browserCheckDownloadsAccess()).agentDownloads).toMatchObject({ path: downloads, custom: false, access: 'granted' });
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [join(userData, 'ignored')] });
    expect((await page.browserChooseAgentDownloadDirectory()).agentDownloads).toMatchObject({ path: downloads, custom: false });

    const picked = join(userData, 'agent-files');
    electron.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [picked] });
    expect((await page.browserChooseAgentDownloadDirectory()).agentDownloads).toMatchObject({ path: picked, custom: true });
    expect(electron.dialog.showOpenDialog).toHaveBeenLastCalledWith(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: downloads });
    expect((await page.browserGetData()).agentDownloads).toMatchObject({ path: picked, custom: true });
    expect((await page.browserUpdatePreferences({ agentDownloadDirectory: null })).agentDownloads).toMatchObject({ path: downloads, custom: false });
  });
});

describe('questions asked by a page', () => {
  function runDialog(contents: FakeContents, dialogType: string, messageText: string, defaultPromptText = ''): Promise<{ accept: boolean; text: string }> {
    return new Promise(resolve => {
      contents.emit('-run-dialog', { frame: { origin: new URL(contents.url).origin }, dialogType, messageText, defaultPromptText }, (accept: boolean, text: string) => { resolve({ accept, text }); });
    });
  }

  it('shows confirm and prompt questions in the app and returns each answer to the page that asked', async () => {
    const shown: BrowserPageDialog[][] = [];
    const stop = page.onBrowserPageDialogs(dialogs => { shown.push(dialogs); });
    const editor = await openPage(page, 'https://editor.example/doc');
    const forms = await openPage(page, 'https://forms.example/');
    const discard = runDialog(editor.contents, 'confirm', 'Discard the draft?');
    const name = runDialog(forms.contents, 'prompt', 'Your name?', 'Guest');
    const dialogs = await page.browserGetPageDialogs();
    expect(dialogs).toMatchObject([
      { browserId: editor.tab, kind: 'confirm', origin: 'https://editor.example', message: 'Discard the draft?' },
      { browserId: forms.tab, kind: 'prompt', origin: 'https://forms.example', message: 'Your name?', defaultValue: 'Guest' },
    ]);
    expect(shown.at(-1)).toEqual(dialogs);

    expect(await page.browserAnswerPageDialog({ dialogId: dialogs[1]!.dialogId, accept: true, text: 'Ada' })).toBe(true);
    expect(await name).toEqual({ accept: true, text: 'Ada' });
    expect(await page.browserAnswerPageDialog({ dialogId: dialogs[0]!.dialogId, accept: false, text: 'ignored' })).toBe(true);
    expect(await discard).toEqual({ accept: false, text: '' });
    expect(await page.browserAnswerPageDialog({ dialogId: dialogs[0]!.dialogId, accept: true })).toBe(false);
    expect(await page.browserGetPageDialogs()).toEqual([]);
    expect(shown.at(-1)).toEqual([]);
    stop();
    const answered = shown.length;
    void runDialog(editor.contents, 'alert', 'Saved');
    expect(shown).toHaveLength(answered);
    expect(await page.browserGetPageDialogs()).toMatchObject([{ kind: 'alert', message: 'Saved' }]);
  });

  it('withdraws the questions of a page that crashed and keeps those of other pages', async () => {
    const shown: BrowserPageDialog[][] = [];
    const stop = page.onBrowserPageDialogs(dialogs => { shown.push(dialogs); });
    const broken = await openPage(page, 'https://broken.example/');
    const healthy = await openPage(page, 'https://healthy.example/');
    void runDialog(broken.contents, 'confirm', 'Leave the call?');
    void runDialog(healthy.contents, 'confirm', 'Keep this?');
    expect(shown.at(-1)).toHaveLength(2);
    broken.contents.emit('render-process-gone', {}, { reason: 'crashed' });
    const kept = [expect.objectContaining({ browserId: healthy.tab, message: 'Keep this?' })];
    expect(shown.at(-1)).toEqual(kept);
    expect(await page.browserGetPageDialogs()).toEqual(kept);
    expect(await page.getBrowserState(broken.tab)).toMatchObject({ loading: false, error: 'The page process stopped unexpectedly.' });
    stop();
  });
});
