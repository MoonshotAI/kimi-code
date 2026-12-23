import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', async () => (await import('../helpers/electronApp')).electron);
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  redactUrlForLog: (url: string) => url,
}));

import { isBrowserOcclusionCapturingFocus, openBrowserLocalFile, setLocalPagesPolicy } from '../../../src/main/browser/browser-view';
import type { KimiDesktopApi } from '../../../src/main/ipc/preload';
import { BROWSER_STATE_URL_MAX, type BrowserState } from '../../../src/shared/browser';
import type { BrowserAnnotationContextRequest } from '../../../src/shared/browser-annotation';
import { contextMenu, newTabId, openInNewWindow, openMainWindow, openPage, pageShowing, startBrowserDesktop, startDownload, viewOf } from '../helpers/browserDesktop';
import { desktop, electron, FakeContents, FakeWindow, type FakeSession } from '../helpers/electronApp';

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
  FakeContents.refuseRestore = '';
  FakeContents.restoring = null;
  vi.useRealTimers();
  win.destroy();
  vi.clearAllMocks();
});

function navigationEvent() { return { preventDefault: vi.fn() }; }

function watchStates(): { of: (tab: string) => BrowserState[]; stop: () => void } {
  const seen: Array<[string, BrowserState]> = [];
  const stop = page.onBrowserState((tab, state) => { seen.push([tab, state]); });
  return { of: tab => seen.filter(([id]) => id === tab).map(([, state]) => state), stop };
}

function failNextLoad(contents: FakeContents, url: string, description: string): void {
  contents.loadURL.mockImplementationOnce(async () => {
    contents.emit('did-start-loading');
    contents.emit('did-fail-load', {}, -105, description, url, true);
    contents.emit('did-stop-loading');
    throw new Error(description);
  });
}

describe('leaving a page', () => {
  it('stops links and redirects to other apps in a tab and in a window, and lets web pages through', async () => {
    const { contents } = await openPage(page, 'https://start.example/');
    const popup = await openInNewWindow(contents, 'https://window.example/');
    for (const source of [contents, popup.webContents]) {
      for (const [target, stopped] of [['mailto:team@start.example', true], ['file:///etc/hosts', true], ['https://next.example/', false]] as const) {
        const link = navigationEvent();
        source.emit('will-navigate', link, target);
        expect([target, link.preventDefault.mock.calls.length]).toEqual([target, stopped ? 1 : 0]);
        const redirect = navigationEvent();
        source.emit('will-redirect', redirect, target, false, true);
        expect([target, redirect.preventDefault.mock.calls.length]).toEqual([target, stopped ? 1 : 0]);
      }
      const frame = navigationEvent();
      source.emit('will-redirect', frame, 'mailto:frame@start.example', false, false);
      expect(frame.preventDefault).not.toHaveBeenCalled();
    }
    expect([contents.url, popup.webContents.url]).toEqual(['https://start.example/', 'https://window.example/']);
  });

  it.each(['will-navigate', 'will-redirect'])('moves a separate window to a site with its own autoplay choice after %s, keeping the way back', async (event) => {
    const { contents } = await openPage(page, 'https://feed.example/');
    const target = `https://${event}.example/film`;
    await page.browserSetSiteAutoplay(target, 'allow');
    const popup = await openInNewWindow(contents, 'https://feed.example/article');
    const leaving = navigationEvent();
    popup.webContents.emit(event, leaving, target, false, true);
    expect(leaving.preventDefault).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => { expect(FakeWindow.getAllWindows().some(item => item.webContents.url === target)).toBe(true); });
    const next = FakeWindow.getAllWindows().find(item => item.webContents.url === target)!;
    expect(popup.destroyed).toBe(true);
    expect(next.options.webPreferences?.autoplayPolicy).toBe('no-user-gesture-required');
    expect(next.webContents.entries.map(entry => entry.url)).toEqual(['https://feed.example/article', target]);
    expect(next.webContents.navigationHistory.canGoBack()).toBe(true);
  });

  it('keeps the page when a link through a site with its own autoplay choice ends in another app', async () => {
    const { contents } = await openPage(page, 'https://invite.example/');
    const popup = await openInNewWindow(contents, 'https://invite.example/window');
    await page.browserSetSiteAutoplay('https://hop.example', 'allow');
    vi.useFakeTimers({ toFake: ['setImmediate'] });
    for (const source of [contents, popup.webContents]) {
      const opened = source.url;
      source.emit('did-start-navigation', { url: 'https://hop.example/go', isMainFrame: true, isSameDocument: false }, 'https://hop.example/go', false, true);
      source.emit('will-redirect', navigationEvent(), 'mailto:team@invite.example', false, true);
      await vi.advanceTimersByTimeAsync(0);
      expect([source.destroyed, source.url]).toEqual([false, opened]);
    }
    expect(popup.destroyed).toBe(false);
  });

  it('does not stop the answer to a sent form when it leads to a site with its own autoplay choice', async () => {
    const { contents } = await openPage(page, 'https://order.example/');
    const popup = await openInNewWindow(contents, 'https://order.example/window');
    await page.browserSetSiteAutoplay('https://receipt.example', 'allow');
    vi.useFakeTimers({ toFake: ['setImmediate'] });
    for (const source of [contents, popup.webContents]) {
      source.answerCommand = method => method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'main' } } } : {};
      const asked = source.commands.filter(command => command.method === 'Page.getFrameTree').length;
      source.emit('did-start-navigation', { url: source.url, isMainFrame: true, isSameDocument: false }, source.url, false, true);
      if (source === popup.webContents) await vi.waitFor(() => { expect(source.commands.filter(command => command.method === 'Page.getFrameTree').length).toBeGreaterThan(asked); });
      await vi.advanceTimersByTimeAsync(0);
      source.debugger.emit('message', {}, 'Network.requestWillBeSent', { type: 'Document', frameId: 'main', request: { url: 'https://order.example/send', method: 'POST', headers: {} } });
      const answer = navigationEvent();
      source.emit('will-redirect', answer, 'https://receipt.example/42', false, true);
      expect(answer.preventDefault).not.toHaveBeenCalled();
      expect(source.destroyed).toBe(false);
    }
  });

  it('opens a local page again on reload after it could not be read', async () => {
    setLocalPagesPolicy(async () => true);
    const { tab, contents } = await openPage(page, 'https://before.example/');
    const address = pathToFileURL(join(userData, 'report.html')).href;
    failNextLoad(contents, address, 'ERR_FILE_NOT_FOUND');
    await openBrowserLocalFile(tab, address).catch(() => undefined);
    expect(await page.getBrowserState(tab)).toMatchObject({ url: address, loading: false, error: 'ERR_FILE_NOT_FOUND' });
    await page.browserReload(tab);
    await vi.waitFor(async () => { expect(await page.getBrowserState(tab)).toMatchObject({ url: address, title: `Title of ${address}`, loading: false }); });
    expect((await page.getBrowserState(tab)).error).toBeUndefined();
    setLocalPagesPolicy(async () => false);
  });

  it('shows a failed page with its reason and loads the same address again on reload', async () => {
    const { tab, contents } = await openPage(page, 'https://status.example/');
    failNextLoad(contents, 'https://down.example/report', 'ERR_NAME_NOT_RESOLVED');
    expect(await page.browserNavigate(tab, 'https://down.example/report')).toMatchObject({ url: 'https://down.example/report', loading: false, error: 'ERR_NAME_NOT_RESOLVED' });
    expect(viewOf(contents).visible).toBe(false);
    await page.browserReload(tab);
    await vi.waitFor(async () => { expect(await page.getBrowserState(tab)).toMatchObject({ url: 'https://down.example/report', title: 'Title of https://down.example/report', loading: false }); });
    expect((await page.getBrowserState(tab)).error).toBeUndefined();
    expect(contents.reload).not.toHaveBeenCalled();
    expect(viewOf(contents).visible).toBe(true);
  });

  it.each([
    ['http://[not-an-address/', 'browser-navigate: invalid address'],
    ['ftp://files.example/', 'browser-navigate: only http(s) URLs are allowed'],
    [`https://long.example/${'ü'.repeat(BROWSER_STATE_URL_MAX / 4)}`, 'browser-navigate: address is too long'],
  ])('refuses an address it cannot open and stays on the current page', async (address, message) => {
    const { tab, contents } = await openPage(page, 'https://stay.example/');
    await expect(page.browserNavigate(tab, address)).rejects.toThrow(message);
    expect(await page.getBrowserState(tab)).toMatchObject({ url: 'https://stay.example/', loading: false });
    expect(contents.loadURL).toHaveBeenCalledTimes(1);
  });
});

describe('tabs', () => {
  it('releases a hidden tab, keeps the shown one, and brings the hidden page back when it is opened again', async () => {
    const first = await openPage(page, 'https://first.example/');
    const second = await openPage(page, 'https://second.example/');
    page.browserSuspend(first.tab);
    page.browserSuspend(second.tab);
    expect([first.contents.destroyed, second.contents.destroyed]).toEqual([true, false]);
    page.browserSetVisible(first.tab, true);
    await page.getBrowserState(first.tab);
    await vi.waitFor(() => { expect(pageShowing('https://first.example/')).not.toBe(first.contents); });
    expect(viewOf(pageShowing('https://first.example/')).visible).toBe(true);
  });

  it('duplicates a released tab with its address and title, and opens the page when the copy is shown', async () => {
    const states = watchStates();
    const source = await openPage(page, 'https://released.example/');
    await openPage(page, 'https://front.example/');
    page.browserSuspend(source.tab);
    expect(source.contents.destroyed).toBe(true);
    const copy = newTabId();
    const shown = { url: 'https://released.example/', title: 'Title of https://released.example/', loading: false };
    expect(await page.browserClone(source.tab, copy)).toMatchObject(shown);
    expect(states.of(copy)).toEqual([expect.objectContaining(shown)]);
    await page.getBrowserState(copy);
    await vi.waitFor(() => { expect(pageShowing('https://released.example/')).not.toBe(source.contents); });
    states.stop();
  });

  it('hears nothing more from a copy that was closed while its page was still opening', async () => {
    const states = watchStates();
    const source = await openPage(page, 'https://slow-copy.example/');
    let open = () => {};
    FakeContents.restoring = new Promise((resolve) => { open = resolve; });
    FakeContents.refuseRestore = 'https://slow-copy.example/';
    const [copy, kept] = [newTabId(), newTabId()];
    for (const tab of [copy, kept]) expect(await page.browserClone(source.tab, tab)).toMatchObject({ url: 'https://slow-copy.example/', loading: true });
    page.browserClose(copy);
    expect(await page.getBrowserState(source.tab)).toMatchObject({ url: 'https://slow-copy.example/', loading: false });
    const before = states.of(copy).length;
    open();
    await vi.waitFor(() => { expect(states.of(kept).at(-1)).toMatchObject({ loading: false, error: 'Cannot open https://slow-copy.example/' }); });
    expect(states.of(copy)).toHaveLength(before);
    states.stop();
  });

  it('duplicates an empty tab, and shows why a duplicated page could not load', async () => {
    const states = watchStates();
    const empty = newTabId();
    const copy = newTabId();
    await page.getBrowserState(empty);
    expect(await page.browserClone(empty, copy)).toMatchObject({ url: '', loading: false });

    const source = await openPage(page, 'https://doc.example/');
    const target = newTabId();
    source.contents.entries[0] = { url: 'https://gone.example/', title: 'Gone' };
    FakeContents.refuseRestore = 'https://gone.example/';
    expect(await page.browserClone(source.tab, target)).toMatchObject({ url: 'https://doc.example/' });
    await vi.waitFor(() => { expect(states.of(target).at(-1)).toMatchObject({ url: 'https://doc.example/', loading: false, error: 'Cannot open https://gone.example/' }); });
    states.stop();
    expect(await page.getBrowserState(target)).toMatchObject({ loading: false, error: 'Cannot open https://gone.example/' });
    expect((await page.getBrowserState(source.tab)).error).toBeUndefined();
    FakeContents.refuseRestore = '';
    await expect(page.browserClone('missing-tab', newTabId())).rejects.toThrow('Source browser tab no longer exists');
    await expect(page.browserClone(source.tab, target)).rejects.toThrow('Target browser tab already exists');
  });

  it('closes every page and window with the main window and leaves nothing behind for the next one', async () => {
    const { tab, contents } = await openPage(page, 'https://work.example/');
    const popup = await openInNewWindow(contents, 'https://work.example/side');
    await page.browserSetOccluded(tab, true);
    win.destroy();
    expect([contents.destroyed, popup.destroyed, isBrowserOcclusionCapturingFocus()]).toEqual([true, true, false]);
    win = openMainWindow();
    expect(await page.getBrowserState(tab)).toMatchObject({ url: '' });
    const next = await openPage(page, 'https://work.example/again');
    const children = win.contentView.children;
    expect(children.indexOf(viewOf(next.contents))).toBeGreaterThan(children.indexOf(win.hostView));
  });

  it('moves open pages into a replacement window at the same size', async () => {
    const { contents } = await openPage(page, 'https://moved.example/');
    const old = win;
    win = openMainWindow();
    expect(win.contentView.children).toContain(viewOf(contents));
    expect(viewOf(contents)).toMatchObject({ visible: true, bounds: { x: 600, y: 80, width: 640, height: 600 } });
    old.destroy();
    expect(contents.destroyed).toBe(false);
  });
});

describe('app menus over a page', () => {
  it('raises the app above the page, takes the keyboard, and gives it back to the page afterwards', async () => {
    const { tab, contents } = await openPage(page, 'https://typing.example/');
    contents.focus();
    const above = () => win.contentView.children.indexOf(win.hostView) > win.contentView.children.indexOf(viewOf(contents));
    expect(above()).toBe(false);
    await page.browserSetOccluded(tab, true);
    expect([above(), win.webContents.isFocused(), isBrowserOcclusionCapturingFocus()]).toEqual([true, true, true]);
    await page.browserSetOccluded(tab, false);
    expect([above(), contents.isFocused(), isBrowserOcclusionCapturingFocus()]).toEqual([false, true, false]);

    await page.browserSetOccluded(tab, true, true);
    expect([above(), contents.isFocused(), isBrowserOcclusionCapturingFocus()]).toEqual([true, true, false]);
    await page.browserFocusChrome();
    expect(win.webContents.isFocused()).toBe(true);
  });

  it('does not take the keyboard from another app when the window is in the background', async () => {
    const { contents } = await openPage(page, 'https://background.example/');
    contents.focus();
    win.focused = false;
    await page.browserFocusChrome();
    expect(contents.isFocused()).toBe(true);
  });
});

describe('page context menu', () => {
  it('asks the app to annotate the element under the pointer, unless the page moved on meanwhile', async () => {
    const asked: BrowserAnnotationContextRequest[] = [];
    const stop = page.onBrowserAnnotationRequested(request => { asked.push(request); });
    const { tab, contents } = await openPage(page, 'https://design.example/');
    contents.runScript = code => /bct_/.test(code) ? true : null;
    const menu = await contextMenu(contents);
    expect(menu.item('Annotate element').enabled).toBe(true);
    menu.choose('Annotate element');
    expect(asked).toEqual([{ browserId: tab, targetId: expect.stringMatching(/^bct_/) }]);
    menu.choose('Inspect element');
    expect(contents.inspectElement).toHaveBeenCalledWith(12, 34);

    const stale = await contextMenu(contents);
    await page.browserNavigate(tab, 'https://design.example/next');
    stale.choose('Annotate element');
    expect(asked).toHaveLength(1);

    contents.runScript = () => false;
    expect((await contextMenu(contents)).item('Annotate element').enabled).toBe(false);
    stop();
  });

  it('opens a link in a tab or window and copies its address', async () => {
    const opened: unknown[] = [];
    const stop = page.onBrowserOpenLinkRequested(request => { opened.push(request); });
    const { tab, contents } = await openPage(page, 'https://links.example/');
    const menu = await contextMenu(contents, { linkURL: 'https://target.example/a', selectionText: ' two  words-here ' });
    menu.choose('Open Link in New Tab');
    expect(opened).toEqual([{ browserId: tab, url: 'https://target.example/a' }]);
    menu.choose('Copy Link Address');
    menu.choose('Copy Link to Highlight');
    expect(electron.clipboard.writeText.mock.calls).toEqual([['https://target.example/a'], ['https://links.example/#:~:text=two%20words%2Dhere']]);
    const mail = await contextMenu(contents, { linkURL: 'mailto:team@links.example' });
    expect([mail.item('Open Link in New Tab').enabled, mail.item('Open Link in New Window').enabled]).toEqual([false, false]);
    stop();
  });
});

describe('downloads', () => {
  it('starts an interrupted download again from its address and refuses one that is not interrupted', async () => {
    await page.browserClearDownloads();
    mkdirSync(join(userData, 'Downloads'), { recursive: true });
    const { contents } = await openPage(page, 'https://files.example/');
    startDownload(contents, 'done.csv').finish('completed');
    startDownload(contents, 'broken.csv').finish('interrupted');
    const items = await page.browserGetDownloads();
    const broken = items.find(item => item.filename === 'broken.csv')!;
    const done = items.find(item => item.filename === 'done.csv')!;
    expect([broken.state, done.state]).toEqual(['interrupted', 'completed']);
    expect(await page.browserOpenDownload(done.id, 'retry')).toBe(false);
    expect(browser.downloadURL).not.toHaveBeenCalled();
    expect(await page.browserOpenDownload(broken.id, 'retry')).toBe(true);
    expect(browser.downloadURL.mock.calls).toEqual([['https://files.example/broken.csv']]);

    startDownload(null, 'broken.csv').finish('completed');
    expect((await page.browserGetDownloads()).filter(item => item.filename.startsWith('broken'))).toMatchObject([{ id: broken.id, state: 'completed', savePath: broken.savePath }]);
  });

  it('saves a background download in Downloads, offers to move it, and lists the new place', async () => {
    await page.browserClearDownloads();
    await page.browserUpdatePreferences({ askWhereToSave: true });
    const { contents } = await openPage(page, 'https://files.example/list');
    await openPage(page, 'https://other-tab.example/');
    const item = startDownload(contents, 'report.csv');
    const saved = item.savePath;
    expect(saved).toBe(join(userData, 'Downloads', 'report.csv'));
    const target = join(userData, 'kept', 'renamed.csv');
    mkdirSync(join(userData, 'kept'), { recursive: true });
    const [notice] = await page.browserGetPageDialogs();
    expect(notice).toMatchObject({ kind: 'download', message: 'report.csv', files: [saved] });
    item.finish('completed');
    const listed: Array<string | undefined> = [];
    const stop = page.onBrowserDownloads(items => { listed.push(items.find(entry => entry.filename === basename(saved))?.savePath); });
    page.browserWatchDownloads(true);
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target });
    expect(await page.browserAnswerPageDialog({ dialogId: notice!.dialogId, accept: true })).toBe(true);
    expect(electron.dialog.showSaveDialog).toHaveBeenCalledWith(win, expect.objectContaining({ defaultPath: saved }));
    await vi.waitFor(() => { expect(existsSync(target)).toBe(true); });
    expect([readFileSync(target, 'utf8'), existsSync(saved)]).toEqual(['a,b,c', false]);
    await vi.waitFor(() => { expect(listed.at(-1)).toBe(target); });
    page.browserWatchDownloads(false);
    stop();
    const kept = JSON.parse(readFileSync(join(userData, 'ui-state.json'), 'utf8')) as { browserDownloads: Array<{ filename: string; savePath?: string }> };
    expect(kept.browserDownloads.find(entry => entry.filename === basename(saved))?.savePath).toBe(target);
    expect((await page.browserGetDownloads()).find(entry => entry.filename === basename(saved))?.savePath).toBe(target);

    const second = startDownload(contents, 'second.csv');
    second.finish('completed');
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: join(userData, 'kept', 'never.csv') });
    const [again] = await page.browserGetPageDialogs();
    await page.browserAnswerPageDialog({ dialogId: again!.dialogId, accept: true });
    expect([existsSync(second.savePath), existsSync(join(userData, 'kept', 'never.csv'))]).toEqual([true, false]);
    expect(electron.dialog.showSaveDialog).toHaveBeenLastCalledWith(win, expect.objectContaining({ defaultPath: join(userData, 'kept', basename(second.savePath)) }));

    const third = startDownload(contents, 'third.csv');
    third.finish('completed');
    const back = join(userData, 'Downloads', 'third-renamed.csv');
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: back });
    const [last] = await page.browserGetPageDialogs();
    await page.browserAnswerPageDialog({ dialogId: last!.dialogId, accept: true });
    await vi.waitFor(() => { expect([existsSync(back), existsSync(third.savePath)]).toEqual([true, false]); });
  });
});
