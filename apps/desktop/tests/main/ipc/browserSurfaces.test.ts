import { existsSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', async () => (await import('../helpers/electronApp')).electron);
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  redactUrlForLog: (url: string) => url,
}));

import { browserAnnotationCommandScript } from '../../../src/main/browser/browser-annotation-script';
import { log } from '../../../src/main/diagnostics/log';
import { IPC } from '../../../src/main/ipc/ipc-channels';
import type { KimiDesktopApi } from '../../../src/main/ipc/preload';
import type { BrowserAnnotationPickOptions } from '../../../src/shared/browser-annotation';
import { BROWSER_CONTROL_ACTIVITIES, type BrowserControlConfig, type BrowserControlOwnership } from '../../../src/shared/browser-control';
import type { BrowserToastEvent, BrowserToastSurfaceConfig } from '../../../src/shared/browser-toast';
import { openMainWindow, openPage, startBrowserDesktop, viewOf } from '../helpers/browserDesktop';
import { desktop, FakeContents, FakeView, type FakeWindow } from '../helpers/electronApp';

let page: KimiDesktopApi;
let userData: string;
let win: FakeWindow;

beforeAll(() => { ({ page, userData } = startBrowserDesktop()); });
afterAll(() => { rmSync(userData, { recursive: true, force: true }); });
beforeEach(() => { win = openMainWindow(); });
afterEach(() => {
  win.destroy();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function surfaces(part: string): FakeView[] {
  return FakeView.all.filter(view => !view.webContents.destroyed && view.webContents.url.includes(part) && win.contentView.children.includes(view));
}

function toastSurface(): FakeView {
  return FakeView.all.findLast(view => !view.webContents.destroyed && view.webContents.url.includes('surface=toast'))!;
}

const pickOptions: BrowserAnnotationPickOptions = {
  borderColor: '#222222', ancestorColor: '#999999', fillColor: 'blue', borderRadius: '4px', transitionDuration: '120ms', transitionTiming: 'ease-out',
  labelColor: 'white', labelFont: 'monospace', labelFontSize: '12px', labelPadding: '2px', labelGap: '4px', labelMaxWidth: '360px', regionLabel: 'Region',
};

function letUserPick(contents: FakeContents): void {
  contents.runScript = (code) => {
    const picked = /const id = "(bc_[^"]+)";/.exec(code);
    if (picked === null) return true;
    return {
      version: 1, id: picked[1], ordinal: 1, label: 'Element', capturedAt: '2026-01-01T00:00:00.000Z',
      page: { url: contents.url, title: contents.title },
      target: { kind: 'element', tagName: 'button', text: 'Save', bounds: { x: 20, y: 30, width: 100, height: 40 } },
      viewport: { width: 640, height: 600, scrollX: 0, scrollY: 0, zoomFactor: 1, devicePixelRatio: 1 },
    };
  };
}

describe('annotating a page', () => {
  it('keeps the picked screenshot after the note is sent, shows its marker, and drops the one that was cancelled', async () => {
    const { tab, contents } = await openPage(page, 'https://design.example/');
    letUserPick(contents);
    const sent = (await page.browserPickAnnotation(tab, pickOptions))!;
    const dropped = (await page.browserPickAnnotation(tab, { ...pickOptions, ordinal: 2 }))!;
    expect(sent.capture.target).toMatchObject({ text: 'Save' });
    expect(sent.anchor).toEqual({ x: 620, y: 110, width: 100, height: 40 });

    await expect(page.browserCompleteAnnotationCapture(sent.assetId!, 'commit')).rejects.toThrow('Annotation capture is not prepared');
    await page.browserCompleteAnnotationCapture(sent.assetId!, 'prepare');
    await page.browserCompleteAnnotationCapture(sent.assetId!, 'commit');
    await page.browserCompleteAnnotationCapture(dropped.assetId!, 'cancel');
    expect(await page.browserReadAnnotationAsset(sent.assetId!)).toEqual({ data: Buffer.from('page').toString('base64'), mimeType: 'image/png', name: `browser-${sent.assetId}.png`, size: 4 });
    await expect(page.browserReadAnnotationAsset(dropped.assetId!)).rejects.toThrow('ENOENT');

    const marked: string[] = [];
    contents.runScript = (code) => { marked.push(code); return true; };
    expect(await page.browserShowAnnotation(sent.assetId!, 3, true)).toEqual({ located: true, browserId: tab });
    expect(await page.browserShowAnnotation(dropped.assetId!, 3, true)).toEqual({ located: false });
    page.browserHideAnnotation(sent.assetId!);
    page.browserHideAnnotation(dropped.assetId!);
    expect(marked).toEqual([browserAnnotationCommandScript('locate', sent.assetId!, 3, '#222222', 'monospace'), browserAnnotationCommandScript('unmark', sent.assetId!)]);

    await page.browserNavigate(tab, 'https://design.example/other');
    expect(await page.browserShowAnnotation(sent.assetId!, 3, true)).toEqual({ located: false });
  });

  it.each([
    ['the user gives up', (tab: string, _contents: FakeContents) => { page.browserCancelAnnotationPick(tab); }],
    ['the page goes elsewhere', (_tab: string, contents: FakeContents) => { contents.emit('did-start-navigation', {}, 'https://elsewhere.example/', false, true); }],
  ])('ends a selection without a screenshot when %s', async (_reason, end) => {
    const { tab, contents } = await openPage(page, 'https://cancel.example/');
    contents.runScript = code => code.includes('const id = "bc_') ? new Promise(() => {}) : true;
    const picking = page.browserPickAnnotation(tab, pickOptions);
    await vi.waitFor(() => { expect(contents.isFocused()).toBe(true); });
    contents.emit('did-start-navigation', {}, 'https://cancel.example/#part', true, true);
    contents.emit('did-start-navigation', {}, 'https://frame.example/', false, false);
    const before = contents.capturePage.mock.calls.length;
    end(tab, contents);
    expect(await picking).toBeNull();
    expect(contents.capturePage).toHaveBeenCalledTimes(before);
  });

  it('deletes only old screenshots that no conversation uses any more', async () => {
    const { tab, contents } = await openPage(page, 'https://old.example/');
    letUserPick(contents);
    const used = (await page.browserPickAnnotation(tab, pickOptions))!.assetId!;
    await page.browserCompleteAnnotationCapture(used, 'prepare');
    await page.browserCompleteAnnotationCapture(used, 'commit');
    const folder = join(userData, 'browser-annotation-assets');
    for (const name of ['old-kept', 'old-unused', 'recent']) writeFileSync(join(folder, `${name}.png`), name);
    writeFileSync(join(folder, 'notes.txt'), 'other');
    const longAgo = new Date(statSync(folder).mtimeMs - 3 * 24 * 60 * 60 * 1000);
    for (const name of ['old-kept.png', 'old-unused.png', 'notes.txt', `${used}.png`]) utimesSync(join(folder, name), longAgo, longAgo);
    await page.browserCollectAnnotationAssets(['old-kept']);
    expect(['old-kept.png', 'old-unused.png', 'recent.png', 'notes.txt', `${used}.png`].map(name => existsSync(join(folder, name)))).toEqual([true, false, true, true, true]);
    rmSync(folder, { recursive: true, force: true });
    await page.browserCollectAnnotationAssets([]);
    expect(readdirSync(userData)).not.toContain('browser-annotation-assets');
  });
});

function controls(...items: BrowserControlConfig['controls']): BrowserControlConfig {
  return {
    controls: items, colorScheme: 'light', reducedMotion: false,
    labels: {
      running: 'Kimi is working', elapsed: '', takeover: 'Take over', takeoverHint: '', pointer: '', typing: '', key: '', scrolling: '', activityTarget: '',
      activities: Object.fromEntries(BROWSER_CONTROL_ACTIVITIES.map(name => [name, name])) as BrowserControlConfig['labels']['activities'],
    },
  };
}

describe('a web page that reaches for the notes and messages of the app', () => {
  it('cannot read, finish, find or remove a note, or take part in a selection', async () => {
    const { tab, contents } = await openPage(page, 'https://noted.example/');
    letUserPick(contents);
    const note = (await page.browserPickAnnotation(tab, pickOptions))!.assetId!;
    const attempts: Array<[string, unknown]> = [
      [IPC.browserPickAnnotation, { browserId: tab, options: pickOptions }],
      [IPC.browserCompleteAnnotationCapture, { id: note, action: 'prepare' }],
      [IPC.browserShowAnnotation, { id: note, ordinal: 1, locate: false }],
    ];
    for (const [channel, payload] of attempts) await expect(desktop.invokeAs(contents, channel, payload)).rejects.toThrow('Unknown annotation sender');
    await page.browserCompleteAnnotationCapture(note, 'prepare');
    await page.browserCompleteAnnotationCapture(note, 'commit');
    await expect(desktop.invokeAs(contents, IPC.browserReadAnnotationAsset, note)).rejects.toThrow('Invalid annotation asset request');
    await expect(desktop.invokeAs(contents, IPC.browserCollectAnnotationAssets, [])).rejects.toThrow('Unknown annotation sender');
    expect(await page.browserReadAnnotationAsset(note)).toMatchObject({ mimeType: 'image/png' });

    const marked: string[] = [];
    contents.runScript = (code) => { marked.push(code); return true; };
    desktop.sendAs(contents, IPC.browserHideAnnotation, note);
    expect(marked).toEqual([]);
    letUserPick(contents);
    const answer = contents.runScript;
    let choose: (() => void) | undefined;
    contents.runScript = code => code.includes('const id = "bc_') ? new Promise((resolve) => { choose = () => { resolve(answer(code)); }; }) : true;
    const picking = page.browserPickAnnotation(tab, pickOptions);
    await vi.waitFor(() => { expect(choose).toBeDefined(); });
    desktop.sendAs(contents, IPC.browserCancelAnnotationPick, tab);
    choose!();
    expect(await picking).toMatchObject({ capture: { target: { text: 'Save' } } });
  });

  it('cannot show, place or answer a message', async () => {
    const events: BrowserToastEvent[] = [];
    const stop = page.onBrowserToastEvent(event => { events.push(event); });
    const { contents } = await openPage(page, 'https://spoof.example/');
    const view = toastSurface();
    desktop.sendAs(view.webContents, IPC.browserToastReady);
    const drawn = () => view.webContents.messages(IPC.browserToastConfig).map(([config]) => config as BrowserToastSurfaceConfig);
    const before = drawn().length;
    desktop.sendAs(contents, IPC.browserToastSync, { groups: [{ position: 'top-right', items: [{ key: 'fake', title: 'Sign in again' }] }] });
    expect(drawn()).toHaveLength(before);
    page.browserToastSync({ groups: [{ position: 'top-right', items: [{ key: 'real', title: 'Update ready' }] }] });
    const shown = drawn().at(-1)!;
    desktop.sendAs(contents, IPC.browserToastMeasured, { revision: shown.revision, width: 300, height: 80 });
    expect(view.visible).toBe(false);
    desktop.sendAs(view.webContents, IPC.browserToastMeasured, { revision: shown.revision, width: 300, height: 80 });
    expect(view.visible).toBe(true);
    desktop.sendAs(contents, IPC.browserToastEvent, { type: 'close', key: shown.items[0]!.key });
    expect(events).toEqual([]);
    stop();
  });
});

describe('while the agent works in a tab', () => {
  it('covers that tab, keeps the keyboard there, and tells the app when the user takes over', async () => {
    const changes: BrowserControlOwnership[] = [];
    const stop = page.onBrowserControlOwnership(state => { changes.push(state); });
    const other = await openPage(page, 'https://other.example/');
    const { tab, contents } = await openPage(page, 'https://agent.example/');
    contents.focus();
    page.browserSetControls(controls(
      { browserId: other.tab, sessionId: 'session-b', turnId: null, status: 'paused' },
      { browserId: tab, sessionId: 'session-a', turnId: 'turn-1', status: 'running' },
    ));
    const [cover] = surfaces('browser-control.html');
    expect(cover).toMatchObject({ visible: true, bounds: { x: 600, y: 80, width: 640, height: 600 } });
    desktop.sendAs(cover!.webContents, 'kimi:browser-control-ready');
    const surface = cover!.webContents.messages('kimi:browser-control-surface').at(-1)![0] as { browserId: string; revision: number };
    expect(surface).toMatchObject({ browserId: tab, labels: { running: 'Kimi is working' } });

    contents.focus();
    win.emit('focus');
    expect(cover!.webContents.isFocused()).toBe(true);
    win.webContents.focus();
    win.emit('focus');
    expect(win.webContents.isFocused()).toBe(true);

    const before = changes.length;
    desktop.sendAs(cover!.webContents, 'kimi:browser-control-takeover', { browserId: other.tab, revision: surface.revision });
    expect(changes).toHaveLength(before);
    desktop.sendAs(cover!.webContents, 'kimi:browser-control-takeover', { browserId: tab, revision: surface.revision });
    expect(changes.at(-1)).toMatchObject({ sessionIds: ['session-a'], browserIds: [tab] });
    expect(cover!.visible).toBe(false);
    const told = changes.length;
    stop();
    page.browserSetControls(controls({ browserId: other.tab, sessionId: 'session-b', turnId: 'turn-2', status: 'running' }));
    page.browserSetControls(controls());
    expect(changes).toHaveLength(told);
  });

  it('gives the page back to the user when the cover cannot be shown', async () => {
    const changes: BrowserControlOwnership[] = [];
    const stop = page.onBrowserControlOwnership(state => { changes.push(state); });
    const { tab } = await openPage(page, 'https://uncovered.example/');
    FakeContents.refuseLoad = 'browser-control.html';
    page.browserSetControls(controls({ browserId: tab, sessionId: 'session-c', turnId: 'turn-1', status: 'running' }));
    await vi.waitFor(() => { expect(changes.at(-1)).toMatchObject({ sessionIds: ['session-c'], browserIds: [tab] }); });
    FakeContents.refuseLoad = '';
    expect(win.contentView.children).toHaveLength(2);
    expect(vi.mocked(log.error).mock.calls).toEqual([['[kimi-desktop] browser control surface failed to load', expect.any(Error)]]);
    stop();
  });

  it('turns focus emulation on for one tab', async () => {
    const { tab, contents } = await openPage(page, 'https://focus.example/');
    expect(await page.browserSetFocusEmulation(tab, true)).toMatchObject({ emulateFocus: true });
    expect(contents.commands).toContainEqual({ method: 'Emulation.setFocusEmulationEnabled', params: { enabled: true } });
    expect(await page.browserSetFocusEmulation(tab, false)).toMatchObject({ emulateFocus: false });
  });
});

describe('messages over a page', () => {
  function toast(): { view: FakeView; config: () => BrowserToastSurfaceConfig } {
    const view = toastSurface();
    return { view, config: () => view.webContents.messages('kimi:browser-toast-config').at(-1)![0] as BrowserToastSurfaceConfig };
  }

  it('shows a message, reports its button to the app, follows the window size, and leaves the page the keyboard', async () => {
    const events: BrowserToastEvent[] = [];
    const stop = page.onBrowserToastEvent(event => { events.push(event); });
    const { contents } = await openPage(page, 'https://reading.example/');
    contents.focus();
    const { view, config } = toast();
    page.browserToastSync({ groups: [{ position: 'top-right', items: [{ key: 'update', title: 'Update ready', actions: [{ label: 'Restart' }] }] }] });
    expect(view.webContents.messages('kimi:browser-toast-config')).toEqual([]);
    desktop.sendAs(view.webContents, 'kimi:browser-toast-ready');
    expect(config()).toMatchObject({ position: 'top-right', viewportWidth: 1280, viewportHeight: 720, items: [{ title: 'Update ready', actions: [{ label: 'Restart' }] }] });
    expect(view.visible).toBe(false);
    desktop.sendAs(view.webContents, 'kimi:browser-toast-measured', { revision: config().revision, width: 300, height: 80 });
    expect(view).toMatchObject({ visible: true, bounds: { width: 300, height: 80 } });
    const right = view.bounds.x + view.bounds.width;

    win.setContentSize(1000, 700);
    win.emit('resize');
    expect(config()).toMatchObject({ viewportWidth: 1000, viewportHeight: 700 });
    expect(view.bounds.x + view.bounds.width).toBe(right - 280);

    const key = config().items[0]!.key;
    desktop.sendAs(view.webContents, 'kimi:browser-toast-event', { type: 'action', key, actionIndex: 0 });
    desktop.sendAs(view.webContents, 'kimi:browser-toast-event', { type: 'close', key });
    desktop.sendAs(view.webContents, 'kimi:browser-toast-event', { type: 'close', key: 'e0:update' });
    expect(events).toEqual([{ type: 'action', key: 'update', actionIndex: 0 }, { type: 'close', key: 'update' }]);

    view.webContents.focus();
    page.browserToastSync({ groups: [] });
    desktop.sendAs(view.webContents, 'kimi:browser-toast-measured', { revision: config().revision, width: 0, height: 0 });
    expect(view.visible).toBe(false);
    expect(contents.isFocused()).toBe(true);
    stop();
    page.browserToastSync({ groups: [{ position: 'top-right', items: [{ key: 'again', title: 'Update ready' }] }] });
    desktop.sendAs(view.webContents, 'kimi:browser-toast-event', { type: 'close', key: config().items[0]!.key });
    expect(events).toHaveLength(2);
  });

  it('returns the keyboard to the app when the page it came from is hidden meanwhile', async () => {
    const { tab, contents } = await openPage(page, 'https://hidden-later.example/');
    contents.focus();
    const { view, config } = toast();
    desktop.sendAs(view.webContents, 'kimi:browser-toast-ready');
    page.browserToastSync({ groups: [{ position: 'bottom-center', items: [{ key: 'note', message: 'Copied' }] }] });
    desktop.sendAs(view.webContents, 'kimi:browser-toast-measured', { revision: config().revision, width: 200, height: 40 });
    view.webContents.focus();
    page.browserSetVisible(tab, false);
    page.browserToastSync({ groups: [] });
    desktop.sendAs(view.webContents, 'kimi:browser-toast-measured', { revision: config().revision, width: 0, height: 0 });
    expect(win.webContents.isFocused()).toBe(true);
    expect(viewOf(contents).visible).toBe(false);
  });

  it('withdraws a message that was removed before it was drawn, and one from before the app reloaded', async () => {
    const { view, config } = toast();
    desktop.sendAs(view.webContents, 'kimi:browser-toast-ready');
    page.browserToastSync({ groups: [{ position: 'top-center', items: [{ key: 'brief', message: 'Saving' }] }] });
    const drawn = config();
    page.browserToastSync({ groups: [] });
    expect(config()).toMatchObject({ items: [], reset: true });
    desktop.sendAs(view.webContents, 'kimi:browser-toast-measured', { revision: drawn.revision, width: 200, height: 40 });
    expect(view.visible).toBe(false);

    page.browserToastSync({ groups: [{ position: 'top-center', items: [{ key: 'later', message: 'Saved' }] }] });
    desktop.sendAs(view.webContents, 'kimi:browser-toast-measured', { revision: config().revision, width: 200, height: 40 });
    expect(view.visible).toBe(true);
    const shown = config().items[0]!.key;
    win.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(view.visible).toBe(false);
    const before = win.webContents.messages('kimi:browser-toast-event').length;
    desktop.sendAs(view.webContents, 'kimi:browser-toast-event', { type: 'close', key: shown });
    expect(win.webContents.messages('kimi:browser-toast-event')).toHaveLength(before);
  });

  it('never lets the message surface open another address', () => {
    const { view } = toast();
    const away = { preventDefault: vi.fn() };
    view.webContents.emit('will-navigate', away, 'https://evil.example/');
    const same = { preventDefault: vi.fn() };
    view.webContents.emit('will-navigate', same, view.webContents.url);
    expect([away.preventDefault.mock.calls.length, same.preventDefault.mock.calls.length]).toEqual([1, 0]);
    expect(view.webContents.windowOpenHandler!({ url: 'https://evil.example/' })).toEqual({ action: 'deny' });
  });
});
