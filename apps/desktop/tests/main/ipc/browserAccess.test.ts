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
import { desktop, type FakeWindow } from '../helpers/electronApp';

const SITE = 'https://site.example';
const TAB = 'shared-tab';

let page: KimiDesktopApi;
let userData: string;
let win: FakeWindow;

beforeAll(() => { ({ page, userData } = startBrowserDesktop()); });
afterAll(() => { rmSync(userData, { recursive: true, force: true }); });
beforeEach(() => {
  win = openMainWindow();
  return () => { win.destroy(); vi.clearAllMocks(); };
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
  ])('is refused before anything changes: %s', async (_name, channel, payload) => {
    const before = [await page.browserGetData(), await page.browserGetSites(), await page.browserGetSessions()];
    await expect(desktop.invokeAs(win.webContents, channel, payload)).rejects.toThrow(/invalid/i);
    expect([await page.browserGetData(), await page.browserGetSites(), await page.browserGetSessions()]).toEqual(before);
  });
});
