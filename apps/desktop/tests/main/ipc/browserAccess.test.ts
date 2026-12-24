import { rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', async () => (await import('../helpers/electronApp')).electron);
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  redactUrlForLog: (url: string) => url,
}));

import { IPC } from '../../../src/main/ipc/ipc-channels';
import type { KimiDesktopApi } from '../../../src/main/ipc/preload';
import { openMainWindow, openPage, startBrowserDesktop, viewOf } from '../helpers/browserDesktop';
import { desktop, electron, type FakeWindow } from '../helpers/electronApp';

const SITE = 'https://site.example';
const TAB = 'shared-tab';

let page: KimiDesktopApi;
let userData: string;
let win: FakeWindow;

beforeAll(() => { ({ page, userData } = startBrowserDesktop()); });
afterAll(() => { rmSync(userData, { recursive: true, force: true }); });
beforeEach(() => {
  win = openMainWindow();
  return () => { win.destroy(); vi.restoreAllMocks(); vi.clearAllMocks(); };
});

const requests: Array<[string, unknown?]> = [
  [IPC.browserGetSessions], [IPC.browserSaveSessions, []], [IPC.browserGetState, TAB], [IPC.browserNavigate, { browserId: TAB, address: 'https://evil.example/' }],
  [IPC.browserLocalPagesAllowed], [IPC.browserBack, TAB], [IPC.browserForward, TAB], [IPC.browserReload, TAB], [IPC.browserFind, { browserId: TAB, text: 'secret', forward: true, findNext: false }], [IPC.browserStopFind, TAB],
  [IPC.browserPrint, TAB], [IPC.browserZoom, { browserId: TAB, action: 'in' }], [IPC.browserSetFocusEmulation, { browserId: TAB, enabled: true }],
  [IPC.browserToggleDeviceMode, TAB], [IPC.browserSetOccluded, { browserId: TAB, occluded: true }], [IPC.browserFocusChrome],
  [IPC.browserGetPermissionRequests], [IPC.browserGetPageDialogs], [IPC.browserGetSites], [IPC.browserGetSite, SITE],
  [IPC.browserSetSitePermission, { origin: SITE, permission: 'camera', setting: 'allow' }], [IPC.browserSetSiteAutoplay, { origin: SITE, setting: 'allow' }],
  [IPC.browserSetSiteSound, { origin: SITE, setting: 'muted' }], [IPC.browserClearSiteData, SITE], [IPC.browserGetSystemPermissionStates],
  [IPC.browserGetData], [IPC.browserUpdatePreferences, { sound: 'muted' }], [IPC.browserChooseAgentDownloadDirectory], [IPC.browserCheckDownloadsAccess],
  [IPC.browserClearHistory], [IPC.browserClearDownloads], [IPC.browserGetDownloads], [IPC.browserClearData, TAB], [IPC.browserCollectAnnotationAssets, []],
  [IPC.browserClone, { sourceId: TAB, targetId: 'copied-tab' }], [IPC.browserOpenDownload, { id: 'download-1', action: 'retry' }], [IPC.browserRemoveDownload, 'download-1'], [IPC.browserCaptureScreenshot, TAB],
  [IPC.browserReadReceipt, { sessionId: 'session-1', receiptId: 'r-0123456789ab' }], [IPC.browserDeleteReceipts, 'session-1'], [IPC.browserCopyReceipts, { sourceId: 'session-1', targetId: 'session-2' }],
];

describe('a web page that reaches for the browser controls', () => {
  it('is refused every request, while the app itself is answered', async () => {
    const { contents } = await openPage(page, `${SITE}/`);
    const before = [await page.browserGetData(), await page.browserGetSites()];
    const answered: string[] = [];
    for (const [channel, payload] of requests) {
      await desktop.invokeAs(contents, channel, payload).then(() => { answered.push(channel); }, () => undefined);
    }
    expect(answered).toEqual([]);
    expect(contents.url).toBe(`${SITE}/`);
    expect([await page.browserGetData(), await page.browserGetSites()]).toEqual(before);
    const refused: string[] = [];
    for (const [channel, payload] of requests) {
      await desktop.invokeAs(win.webContents, channel, payload).catch((error: unknown) => { refused.push(`${channel}: ${String(error)}`); });
    }
    expect(refused).toEqual([]);
    expect(await page.browserGetSite(SITE)).toMatchObject({ permissions: { camera: 'allow' }, autoplay: 'allow', sound: 'muted' });
  });

  it('cannot answer the questions it asks the user, or open the system settings', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    const { contents } = await openPage(page, 'https://asks.example/');
    const allowed = desktop.partition('persist:kimi-browser').ask(contents, 'notifications', { requestingUrl: 'https://asks.example/' });
    const confirmed = new Promise(resolve => { contents.emit('-run-dialog', { frame: { origin: 'https://asks.example' }, dialogType: 'confirm', messageText: 'Pay now?' }, resolve); });
    const [requests, dialogs] = [await page.browserGetPermissionRequests(), await page.browserGetPageDialogs()];
    const permission = { requestId: requests[0]!.requestId, decision: 'allow-always' } as const;
    const answer = { dialogId: dialogs[0]!.dialogId, accept: true };
    await expect(desktop.invokeAs(contents, IPC.browserResolvePermissionRequest, permission)).rejects.toThrow('Invalid browser permission decision');
    await expect(desktop.invokeAs(contents, IPC.browserAnswerPageDialog, answer)).rejects.toThrow('Invalid browser dialog answer');
    await expect(desktop.invokeAs(contents, IPC.browserOpenSystemPermissionSettings, 'camera')).rejects.toThrow('Invalid system permission settings request');
    expect(electron.shell.openExternal).not.toHaveBeenCalled();
    expect([await page.browserGetPermissionRequests(), await page.browserGetPageDialogs()]).toEqual([requests, dialogs]);
    expect(await page.browserResolvePermissionRequest({ ...permission, decision: 'block' })).toBe(true);
    expect(await page.browserAnswerPageDialog({ ...answer, accept: false })).toBe(true);
    expect(await Promise.all([allowed, confirmed])).toEqual([false, false]);
    await page.browserSetSitePermission('https://asks.example', 'notifications', 'ask');
  });

  it('cannot release the tab it runs in while another tab is in front', async () => {
    const hidden = await openPage(page, `${SITE}/behind`);
    await openPage(page, `${SITE}/front`);
    desktop.sendAs(hidden.contents, IPC.browserSuspend, hidden.tab);
    expect(hidden.contents.destroyed).toBe(false);
    page.browserSuspend(hidden.tab);
    expect(hidden.contents.destroyed).toBe(true);
  });

  it('cannot move, hide, control or close the tab it runs in', async () => {
    const { tab, contents } = await openPage(page, `${SITE}/tab`);
    const view = viewOf(contents);
    const messages: Array<[string, unknown]> = [
      [IPC.browserSetBounds, { browserId: tab, bounds: { x: 0, y: 0, width: 1200, height: 800 } }], [IPC.browserSetVisible, { browserId: tab, visible: false }], [IPC.browserClose, tab], [IPC.browserSuspend, tab],
    ];
    for (const [channel, payload] of messages) desktop.sendAs(contents, channel, payload);
    expect([view.bounds, view.visible, contents.destroyed]).toEqual([{ x: 600, y: 80, width: 640, height: 600 }, true, false]);
    for (const [channel, payload] of messages.slice(0, 3)) desktop.sendAs(win.webContents, channel, payload);
    expect([view.bounds, view.visible]).toEqual([{ x: 0, y: 0, width: 1200, height: 800 }, false]);
    await vi.waitFor(() => { expect(contents.destroyed).toBe(true); });
  });
});

describe('a broken request from the app', () => {
  it.each<[string, string, unknown]>([
    ['a tab name that is not one', IPC.browserReload, ''],
    ['a zoom step that does not exist', IPC.browserZoom, { browserId: 'tab', action: 'huge' }],
    ['a search without a text', IPC.browserFind, { browserId: 'tab' }],
    ['an unknown sound setting', IPC.browserUpdatePreferences, { sound: 'loud' }],
    ['a site that is not a web address', IPC.browserClearSiteData, 'not a site'],
    ['a permission the browser does not offer', IPC.browserSetSitePermission, { origin: SITE, permission: 'root', setting: 'allow' }],
    ['a copy without a target', IPC.browserClone, { sourceId: 'tab' }],
    ['covering a tab without saying whether', IPC.browserSetOccluded, { browserId: 'tab' }],
    ['a saved session list that is not a list', IPC.browserSaveSessions, 'none'],
    ['an answer to a page that is neither yes nor no', IPC.browserAnswerPageDialog, { dialogId: 'dialog-1', accept: 'yes' }],
    ['a permission decision that does not exist', IPC.browserResolvePermissionRequest, { requestId: 'request-1', decision: 'maybe' }],
    ['system settings for a permission the browser does not offer', IPC.browserOpenSystemPermissionSettings, 'printer'],
  ])('is refused before anything changes: %s', async (_name, channel, payload) => {
    const before = [await page.browserGetData(), await page.browserGetSites(), await page.browserGetSessions()];
    await expect(desktop.invokeAs(win.webContents, channel, payload)).rejects.toThrow(/invalid/i);
    expect([await page.browserGetData(), await page.browserGetSites(), await page.browserGetSessions()]).toEqual(before);
  });
});

describe('the bridge between the app and the browser', () => {
  it.each<[string, () => Promise<unknown>, string]>([
    ['settings of a site that is not a web address', () => page.browserGetSite('about:blank'), 'Invalid site'],
    ['data of a site that is not a web address', () => page.browserClearSiteData('file:///etc'), 'Invalid site'],
    ['a permission that does not exist', () => page.browserSetSitePermission(SITE, 'root' as never, 'allow'), 'Invalid site permission'],
    ['an autoplay setting that does not exist', () => page.browserSetSiteAutoplay(SITE, 'loud' as never), 'Invalid site autoplay setting'],
    ['a sound setting that does not exist', () => page.browserSetSiteSound(SITE, 'loud' as never), 'Invalid site sound setting'],
    ['a permission decision that does not exist', () => page.browserResolvePermissionRequest({ requestId: 'request-1', decision: 'maybe' as never }), 'Invalid browser permission decision'],
    ['an answer that is neither yes nor no', () => page.browserAnswerPageDialog({ dialogId: 'dialog-1', accept: 'yes' as never }), 'Invalid browser dialog answer'],
    ['system settings for a permission that does not exist', () => page.browserOpenSystemPermissionSettings('printer' as never), 'Invalid system permission settings request'],
    ['covering a tab without saying whether', () => page.browserSetOccluded('tab', undefined as never), 'Invalid browser occlusion request'],
  ])('sends nothing and says why for %s', async (_name, ask, message) => {
    const sent = vi.spyOn(electron.ipcRenderer, 'invoke');
    await expect(ask()).rejects.toThrow(message);
    expect(sent.mock.calls).toEqual([]);
  });

  it.each<[string, () => Promise<unknown>, unknown, string]>([
    ['the list of sites', () => page.browserGetSites(), { origin: SITE }, 'Invalid site settings response'],
    ['a site in the list', () => page.browserGetSites(), [{ origin: SITE }], 'Invalid site settings response'],
    ['one site', () => page.browserGetSite(SITE), null, 'Invalid site settings response'],
    ['a site with a new permission', () => page.browserSetSitePermission(SITE, 'camera', 'allow'), { origin: SITE }, 'Invalid site settings response'],
    ['a site with new autoplay', () => page.browserSetSiteAutoplay(SITE, 'allow'), { origin: SITE }, 'Invalid site settings response'],
    ['a site with new sound', () => page.browserSetSiteSound(SITE, 'on'), { origin: SITE }, 'Invalid site settings response'],
    ['a cleared site', () => page.browserClearSiteData(SITE), undefined, 'Invalid site settings response'],
    ['waiting permission questions', () => page.browserGetPermissionRequests(), [{ requestId: 'request-1' }], 'Invalid browser permission requests'],
    ['waiting page questions', () => page.browserGetPageDialogs(), [{ dialogId: 'dialog-1' }], 'Invalid browser dialogs'],
    ['permissions the system denies', () => page.browserGetSystemPermissionStates(), ['printer'], 'Invalid system permission states response'],
    ['the chosen download folder', () => page.browserChooseAgentDownloadDirectory(), { history: [] }, 'browser-choose-agent-download-directory: invalid response'],
    ['access to the downloads folder', () => page.browserCheckDownloadsAccess(), null, 'browser-check-downloads-access: invalid response'],
  ])('reports an answer it cannot read instead of showing it as %s', async (_name, ask, broken, message) => {
    vi.spyOn(electron.ipcRenderer, 'invoke').mockResolvedValueOnce(broken);
    await expect(ask()).rejects.toThrow(message);
  });
});
