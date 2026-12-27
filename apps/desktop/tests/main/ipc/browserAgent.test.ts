import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', async () => (await import('../helpers/electronApp')).electron);
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  redactUrlForLog: (url: string) => url,
}));

import { saveBrowserDownloadsAccess } from '../../../src/main/app/ui-state';
import { browserAgentControl, browserSubagentControl } from '../../../src/main/browser/browser-agent-control';
import { runBrowserAutomation } from '../../../src/main/browser/browser-automation';
import type { KimiDesktopApi } from '../../../src/main/ipc/preload';
import { BROWSER_AUTOMATION_PROTOCOL, type BrowserRunRequest, type BrowserRunResult } from '../../../src/shared/browser-automation';
import type { BrowserUiState } from '../../../src/shared/browser-automation-ui';
import { BROWSER_CONTROL_ACTIVITIES, type BrowserControlConfig } from '../../../src/shared/browser-control';
import { newTabId, openInNewWindow, openMainWindow, openPage, pageShowing, startBrowserDesktop, startDownload } from '../helpers/browserDesktop';
import { desktop, electron, FakeContents, type FakeWindow } from '../helpers/electronApp';

type Operation = BrowserRunRequest extends infer Request ? Request extends BrowserRunRequest ? Omit<Request, 'protocol'> : never : never;

let page: KimiDesktopApi;
let userData: string;
let win: FakeWindow;
let panel: BrowserUiState;
let stopPanel: () => void;

beforeAll(() => { ({ page, userData } = startBrowserDesktop()); });
afterAll(() => { rmSync(userData, { recursive: true, force: true }); });
beforeEach(() => {
  win = openMainWindow();
  stopPanel = page.onBrowserAutomationUiRequest(request => {
    if ('cancel' in request) return;
    page.browserAutomationUiRespond({ requestId: request.requestId, ok: true, state: panel });
  });
});
afterEach(() => {
  FakeContents.refuseRestore = '';
  FakeContents.restoring = null;
  stopPanel();
  win.destroy();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function run(operation: Operation, signal?: AbortSignal): Promise<BrowserRunResult> {
  return runBrowserAutomation({ protocol: BROWSER_AUTOMATION_PROTOCOL, ...operation } as BrowserRunRequest, signal);
}

function controls(browserId: string, sessionId: string): BrowserControlConfig {
  const names = ['running', 'elapsed', 'takeover', 'takeoverHint', 'pointer', 'typing', 'key', 'scrolling', 'activityTarget'];
  const labels = { ...Object.fromEntries(names.map(name => [name, name])), activities: Object.fromEntries(BROWSER_CONTROL_ACTIVITIES.map(name => [name, name])) } as BrowserControlConfig['labels'];
  return { controls: [{ browserId, sessionId, turnId: 'turn-1', status: 'running' }], colorScheme: 'light', reducedMotion: true, labels };
}

async function agentTab(url: string): Promise<{ tab: string; contents: FakeContents }> {
  const opened = await openPage(page, url);
  panel = { turnId: 'turn-1', panelVisible: true, activeTabId: 'work', tabs: [{ tabId: 'work', browserId: opened.tab }], controlledTabId: 'work', controlledLeaseId: 'lease-1' };
  page.browserSetControls(controls(opened.tab, `session-${opened.tab}`));
  opened.contents.answerCommand = method => method === 'Page.captureScreenshot' ? { data: Buffer.from('pixels').toString('base64') } : method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'main' } } } : {};
  opened.contents.runScript = code => code.includes('visualViewport?.width') ? { cssWidth: 640, cssHeight: 360, scrollX: 0, scrollY: 0, deviceScaleFactor: 1 } : null;
  return opened;
}

function input(contents: FakeContents): Array<Record<string, unknown>> {
  return contents.commands.filter(command => command.method.startsWith('Input.')).map(command => ({ ...command.params }));
}

function watchCover(): FakeContents {
  const cover = pageShowing('app://renderer/browser-control.html');
  desktop.sendAs(cover, 'kimi:browser-control-ready');
  return cover;
}

function fileInput(contents: FakeContents, accept: string): void {
  const url = new URL(contents.url).origin;
  contents.answerCommand = (method) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: `${url}/`, securityOrigin: url } } };
    if (method === 'DOM.resolveNode') return { object: { objectId: 'input-1' } };
    return method === 'Runtime.callFunctionOn' ? { result: { value: { accept, directory: false } } } : {};
  };
}

describe('the agent uses a page by its screenshot', () => {
  it('points, clicks, scrolls, drags and types where the screenshot showed the target', async () => {
    const { tab, contents } = await agentTab('https://board.example/');
    const shot = await run({ operation: 'page.visual.snapshot', tabId: 'work' });
    expect(shot).toMatchObject({ ok: true, visual: { width: 1280, height: 720, viewport: { width: 640, height: 600 } } });
    const snapshotId = shot.visual!.snapshotId;
    const steps: Array<[Operation, Array<Record<string, unknown>>]> = [
      [{ operation: 'page.visual.hover', tabId: 'work', snapshotId, x: 200, y: 100 }, [{ type: 'mouseMoved', x: 100, y: 50 }]],
      [{ operation: 'page.visual.click', tabId: 'work', snapshotId, x: 400, y: 200, button: 'right' }, [
        { type: 'mousePressed', x: 200, y: 100, button: 'right', clickCount: 1 }, { type: 'mouseReleased', x: 200, y: 100, button: 'right', clickCount: 1 },
      ]],
      [{ operation: 'page.visual.scroll', tabId: 'work', snapshotId, x: 640, y: 360, deltaX: 0, deltaY: 80 }, [{ type: 'mouseWheel', x: 320, y: 180, deltaX: 0, deltaY: 80 }]],
      [{ operation: 'page.visual.press_key', tabId: 'work', keys: ['Enter'] }, [
        expect.objectContaining({ type: 'keyDown', key: 'Enter', text: '\r' }) as Record<string, unknown>, expect.objectContaining({ type: 'keyUp', key: 'Enter' }) as Record<string, unknown>,
      ]],
    ];
    for (const [operation, sent] of steps) {
      contents.commands = [];
      expect(await run(operation)).toMatchObject({ ok: true, operation: operation.operation, tab: { tabId: 'work', browserId: tab, active: true, url: 'https://board.example/' } });
      expect(input(contents)).toEqual(sent);
    }
    contents.commands = [];
    expect(await run({ operation: 'page.visual.drag', tabId: 'work', snapshotId, from: { x: 0, y: 0 }, to: { x: 640, y: 360 } })).toMatchObject({ ok: true });
    const drag = input(contents);
    expect([drag[1], drag.at(-1)]).toEqual([
      { type: 'mousePressed', x: 0, y: 0, button: 'left', buttons: 1, clickCount: 1 }, { type: 'mouseReleased', x: 320, y: 180, button: 'left', buttons: 0, clickCount: 1 },
    ]);
    expect(await run({ operation: 'page.visual.click', tabId: 'work', snapshotId, x: 1280, y: 10 })).toMatchObject({ ok: false, error: { code: 'COORDINATE_OUT_OF_BOUNDS' } });
    const crop = await run({ operation: 'page.visual.crop', tabId: 'work', snapshotId, region: { x: 10, y: 20, width: 30, height: 40 } });
    expect(crop).toMatchObject({ ok: true, crop: { sourceSnapshotId: snapshotId, region: { x: 10, y: 20, width: 30, height: 40 }, width: 30, height: 40 } });

    expect(await run({ operation: 'tab.navigate', tabId: 'work', url: 'https://board.example/next' })).toMatchObject({ ok: true, tab: { url: 'https://board.example/next' } });
    contents.commands = [];
    expect(await run({ operation: 'page.visual.hover', tabId: 'work', snapshotId, x: 200, y: 100 })).toMatchObject({ ok: false, error: { code: 'STALE_SNAPSHOT' } });
    await page.browserNavigate(tab, 'https://board.example/typed-by-the-user');
    expect(await run({ operation: 'page.visual.press_key', tabId: 'work', keys: ['Enter'] })).toMatchObject({ ok: false, error: { code: 'BROWSER_USER_TAKEOVER' } });
    expect(input(contents)).toEqual([]);
  });

  it('clicks only when something clickable is there, and otherwise names what is nearby', async () => {
    const { contents } = await agentTab('https://canvas.example/');
    const snapshotId = (await run({ operation: 'page.visual.snapshot', tabId: 'work' })).visual!.snapshotId;
    const probe = { outcome: 'no_target', nearby: [], elementsSnapshotId: 'elements-1', radius: 48, coordinateSpace: 'image', truncated: false, needsVisualConfirmation: true, message: '' };
    const answers: unknown[] = [];
    contents.runScript = code => code.includes('guardRef') ? answers.shift() : null;
    contents.commands = [];

    answers.push({ ...probe });
    expect(await run({ operation: 'page.visual.click_if_interactive', tabId: 'work', snapshotId, x: 200, y: 100 })).toMatchObject({
      ok: true, click: { outcome: 'no_target', message: expect.stringContaining('No clickable element was detected here or nearby. No click was sent.') },
    });
    answers.push({ ...probe, needsVisualConfirmation: false, nearby: [{ tagName: 'button', name: 'Save' }] });
    expect(await run({ operation: 'page.visual.click_if_interactive', tabId: 'work', snapshotId, x: 200, y: 100 })).toMatchObject({
      ok: true, click: { outcome: 'no_target', nearby: [{ name: 'Save' }], message: expect.stringContaining('No interactive element at the requested point. No click was sent.') },
    });
    expect(input(contents)).toEqual([]);
    answers.push({ ...probe, needsVisualConfirmation: false, target: { ref: 'e1', name: 'Save' } }, true);
    expect(await run({ operation: 'page.visual.click_if_interactive', tabId: 'work', snapshotId, x: 200, y: 100 })).toMatchObject({ ok: true, click: { outcome: 'clicked', target: { name: 'Save' } } });
    expect(input(contents)).toMatchObject([{ type: 'mousePressed', x: 100, y: 50, button: 'left' }, { type: 'mouseReleased', x: 100, y: 50 }]);
    contents.commands = [];
    answers.push({ ...probe, needsVisualConfirmation: false, target: { ref: 'e1', name: 'Save' } }, false);
    expect(await run({ operation: 'page.visual.click_if_interactive', tabId: 'work', snapshotId, x: 200, y: 100 })).toMatchObject({ ok: false, error: { code: 'ELEMENT_NOT_INTERACTABLE' } });
    expect(input(contents).filter(event => event['type'] === 'mousePressed')).toEqual([]);
  });
});

describe('the agent uses a page by its elements', () => {
  it.each<[string[], Record<string, unknown>]>([
    [['7'], { key: '7', code: 'Digit7', windowsVirtualKeyCode: 55, text: '7', type: 'keyDown', modifiers: 0 }],
    [['Shift', '7'], { key: '&', code: 'Digit7', windowsVirtualKeyCode: 55, text: '&', type: 'keyDown', modifiers: 8 }],
    [['$'], { key: '$', code: 'Digit4', windowsVirtualKeyCode: 52, text: '$', type: 'keyDown', modifiers: 0 }],
    [['Shift', '/'], { key: '?', code: 'Slash', windowsVirtualKeyCode: 191, text: '?', type: 'keyDown', modifiers: 8 }],
    [['F11'], { key: 'F11', code: 'F11', windowsVirtualKeyCode: 122, type: 'rawKeyDown', modifiers: 0 }],
    [['Alt', 'Down'], { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, type: 'rawKeyDown', modifiers: 1 }],
    [['é'], { key: 'é', text: 'é', type: 'keyDown', modifiers: 0 }],
  ])('presses %s in a field the way a keyboard would', async (keys, pressed) => {
    const { contents } = await agentTab('https://keys.example/');
    contents.runScript = code => code.includes('__kimiBrowserElementState') ? { ok: true } : null;
    contents.commands = [];
    expect(await run({ operation: 'page.element.press_key', tabId: 'work', snapshotId: 'elements-1', ref: 'e1', keys })).toMatchObject({ ok: true });
    const sent = input(contents);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject(pressed);
    expect(sent[1]).toMatchObject({ type: 'keyUp', key: pressed['key'], modifiers: pressed['modifiers'] });
  });

  it('shows the user which control it is about to use, and says when the page has no such key', async () => {
    const { tab, contents } = await agentTab('https://form.example/');
    const cover = pageShowing('app://renderer/browser-control.html');
    desktop.sendAs(cover, 'kimi:browser-control-ready');
    let described: unknown = { label: 'Send message', rect: { x: 10, y: 20, width: 30, height: 40 } };
    contents.runScript = code => code.includes('const field =') ? described : code.includes('__kimiBrowserElementState') ? { ok: true, point: { x: 25, y: 40 } } : null;
    contents.commands = [];
    const click = { operation: 'page.element.click' as const, tabId: 'work', snapshotId: 'elements-1', ref: 'e1' };
    expect(await run(click)).toMatchObject({ ok: true });
    const targets = () => cover.messages('kimi:browser-control-activity').flatMap(([activity]) => (activity as { target?: string }).target === undefined ? [] : [activity]);
    await vi.waitFor(() => { expect(targets().at(-1)).toMatchObject({ browserId: tab, target: 'Send message', rect: { x: 10, y: 20, width: 30, height: 40 } }); });
    expect(input(contents)).toMatchObject([{ type: 'mousePressed', x: 25, y: 40 }, { type: 'mouseReleased', x: 25, y: 40 }]);
    const shown = targets().length;
    described = { label: 'Broken', rect: { x: 'left' } };
    expect(await run(click)).toMatchObject({ ok: true });
    expect(targets()).toHaveLength(shown);

    contents.commands = [];
    expect(await run({ operation: 'page.element.press_key', tabId: 'work', snapshotId: 'elements-1', ref: 'e1', keys: ['Hyper'] })).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST', message: 'Unsupported browser key: Hyper' } });
    expect(input(contents)).toEqual([]);
  });

  it('types into the focused field and reads the text back', async () => {
    const { contents } = await agentTab('https://notes.example/');
    contents.commands = [];
    expect(await run({ operation: 'page.visual.type_text', tabId: 'work', text: 'Buy milk' })).toMatchObject({ ok: true, tab: { url: 'https://notes.example/' } });
    expect(input(contents)).toEqual([{ text: 'Buy milk' }]);
    contents.commands = [];
    expect(await run({ operation: 'page.visual.type_text', tabId: 'work', text: '', replace: true })).toMatchObject({ ok: true });
    expect(input(contents).map(event => `${String(event['type'])} ${String(event['key'])}`)).toEqual(['rawKeyDown A', 'keyUp A', 'rawKeyDown Backspace', 'keyUp Backspace']);

    contents.runScript = () => ({ blocks: [{ id: 't1', role: 'text', text: 'Buy milk' }], scanTruncated: false, title: 'Notes', url: 'https://notes.example/' });
    expect(await run({ operation: 'page.text.snapshot', tabId: 'work' })).toMatchObject({ ok: true, text: { scope: 'viewport', blocks: [{ text: 'Buy milk' }], truncated: false, nextCursor: null } });
  });
});

describe('what the user sees over the page while the agent works', () => {
  it('names each kind of action while it runs, and nothing once it is done', async () => {
    const { tab, contents } = await agentTab('https://watched.example/');
    const cover = watchCover();
    const shown = () => cover.messages('kimi:browser-control-activity').map(([message]) => message as { browserId: string; activity: string | null });
    const element = { tabId: 'work', snapshotId: 'elements-1', ref: 'e1' } as const;
    const snapshotId = (await run({ operation: 'page.visual.snapshot', tabId: 'work' })).visual!.snapshotId;
    const at = { tabId: 'work', snapshotId, x: 200, y: 100 } as const;
    contents.runScript = (code) => {
      if (code.includes('guardRef')) return { outcome: 'no_target', nearby: [], elementsSnapshotId: 'elements-1', radius: 48, coordinateSpace: 'image', truncated: false, needsVisualConfirmation: true, message: '' };
      if (code.includes('collectBrowserText')) return { blocks: [], scanTruncated: false, title: 'Watched', url: 'https://watched.example/' };
      if (code.includes('__kimiBrowserElementState')) return { ok: true, point: { x: 25, y: 40 } };
      return code.includes('visualViewport?.width') ? { cssWidth: 640, cssHeight: 360, scrollX: 0, scrollY: 0, deviceScaleFactor: 1 } : null;
    };
    const steps: Array<[string, Operation]> = [
      ['capturing', { operation: 'page.visual.snapshot', tabId: 'work' }],
      ['capturing', { operation: 'page.visual.crop', tabId: 'work', snapshotId, region: { x: 0, y: 0, width: 20, height: 20 } }],
      ['clicking', { operation: 'page.visual.click_if_interactive', ...at }],
      ['clicking', { operation: 'page.visual.click', ...at }],
      ['hovering', { operation: 'page.visual.hover', ...at }],
      ['scrolling', { operation: 'page.visual.scroll', ...at, deltaX: 0, deltaY: 40 }],
      ['dragging', { operation: 'page.visual.drag', tabId: 'work', snapshotId, from: { x: 0, y: 0 }, to: { x: 20, y: 20 } }],
      ['typing', { operation: 'page.visual.type_text', tabId: 'work', text: 'hi' }],
      ['pressing', { operation: 'page.visual.press_key', tabId: 'work', keys: ['Enter'] }],
      ['reading', { operation: 'page.text.snapshot', tabId: 'work' }],
      ['hovering', { operation: 'page.element.hover', ...element }],
      ['typing', { operation: 'page.element.fill', ...element, text: 'Ada' }],
      ['waiting', { operation: 'tab.wait_for_load', tabId: 'work', state: 'complete' }],
      ['answering', { operation: 'page.dialog.get', tabId: 'work' }],
      ['navigating', { operation: 'tab.navigate', tabId: 'work', url: 'https://watched.example/two' }],
      ['navigating', { operation: 'tab.go_back', tabId: 'work' }],
      ['navigating', { operation: 'tab.go_forward', tabId: 'work' }],
      ['navigating', { operation: 'tab.reload', tabId: 'work' }],
    ];
    for (const [activity, operation] of steps) {
      await vi.waitFor(() => { expect(shown().at(-1)?.activity).toBeNull(); });
      const before = shown().length;
      expect(await run(operation)).toMatchObject({ ok: true, operation: operation.operation });
      expect([operation.operation, shown().slice(before).find(message => message.activity !== null)]).toEqual([operation.operation, expect.objectContaining({ browserId: tab, activity })]);
    }
    await vi.waitFor(() => { expect(shown().at(-1)).toMatchObject({ browserId: tab, activity: null }); });
  });
});

describe('a page the agent works in tries to leave the browser', () => {
  it.each(['will-navigate', 'will-redirect'])('keeps the page and tells the agent and the user which address was refused (%s)', async (event) => {
    const { contents } = await agentTab(`https://${event}.example/`);
    const cover = watchCover();
    const popup = await openInNewWindow(contents, `https://${event}.example/form`);
    for (const [source, address] of [[contents, 'mailto:tab@acme.example'], [popup.webContents, 'mailto:window@acme.example']] as const) {
      source.emit(event, { preventDefault: vi.fn() }, address, false, true);
      const refused = expect.objectContaining({ kind: 'external-app', outcome: 'blocked', origin: `https://${event}.example`, message: address }) as unknown;
      const result = await run({ operation: 'browser.get_state' });
      expect(result.handledDialogs).toEqual([refused]);
      expect(result.notices).toEqual([expect.stringContaining(`The page tried to open "${address}"`)]);
      expect((cover.messages('kimi:browser-control-dialogs').at(-1)![0] as { records: unknown[] }).records).toContainEqual(refused);
    }
    expect((await run({ operation: 'browser.get_state' })).handledDialogs).toBeUndefined();
    expect([contents.destroyed, popup.destroyed]).toEqual([false, false]);
  });
});

describe('a page the agent works in asks for a file', () => {
  it('asks the agent instead of opening the file picker, and attaches the file it names', async () => {
    const folder = join(userData, 'Downloads');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'list.csv'), 'a,b');
    const { contents } = await agentTab('https://upload.example/');
    fileInput(contents, '.csv, text/plain');
    contents.debugger.emit('message', {}, 'Page.fileChooserOpened', { frameId: 'main', mode: 'selectSingle', backendNodeId: 7 });
    let dialogId = '';
    await vi.waitFor(async () => {
      const asked = await run({ operation: 'page.dialog.get', tabId: 'work' });
      expect(asked.pendingDialogs).toMatchObject([{ kind: 'file', origin: 'https://upload.example', accept: ['.csv', 'text/plain'], multiple: false, answerer: 'agent' }]);
      dialogId = asked.pendingDialogs![0]!.dialogId;
    });
    expect(await run({ operation: 'page.dialog.respond', tabId: 'work', dialogId, accept: true, files: [join(folder, 'list.csv')] })).toMatchObject({ ok: true, dialog: { kind: 'file', outcome: 'accepted' } });
    expect(contents.commands.filter(command => command.method === 'DOM.setFileInputFiles')).toEqual([
      { method: 'DOM.setFileInputFiles', params: { files: [expect.stringMatching(/list\.csv$/)], backendNodeId: 7 } },
    ]);
    expect(electron.dialog.showOpenDialog).not.toHaveBeenCalled();
  });

  it('does not ask any more when the page crashed before the question was ready', async () => {
    const { contents } = await agentTab('https://crashing.example/');
    fileInput(contents, '.csv');
    const answer = contents.answerCommand;
    let describe = () => {};
    const reading = new Promise<void>((resolve) => { describe = resolve; });
    contents.answerCommand = async (method, params) => {
      if (method === 'DOM.resolveNode') await reading;
      return answer(method, params);
    };
    contents.debugger.emit('message', {}, 'Page.fileChooserOpened', { frameId: 'main', mode: 'selectSingle', backendNodeId: 7 });
    await vi.waitFor(() => { expect(contents.commands.map(command => command.method)).toContain('DOM.resolveNode'); });
    contents.emit('render-process-gone', {}, { reason: 'crashed' });
    describe();
    await vi.waitFor(() => { expect(contents.commands.some(command => String(command.params?.['functionDeclaration']).includes('new Event("cancel"'))).toBe(true); });
    expect(await page.browserGetPageDialogs()).toEqual([]);
  });
});

describe('files the agent downloads', () => {
  it('go to the downloads folder without asking, and only the user is asked where to save', async () => {
    mkdirSync(join(userData, 'Downloads'), { recursive: true });
    const { contents } = await agentTab('https://files.example/');
    await page.browserUpdatePreferences({ askWhereToSave: true });
    const report = startDownload(contents, 'report.csv');
    report.finish('completed');
    expect(report.asked).toBe(false);
    expect(readFileSync(join(userData, 'Downloads', 'report.csv'), 'utf8')).toBe('a,b,c');
    const listed = await run({ operation: 'browser.get_downloads' });
    expect(listed).toMatchObject({ ok: true, downloads: [{ filename: 'report.csv', state: 'completed', savePath: join(userData, 'Downloads', 'report.csv') }] });
    expect((await page.browserGetData()).agentDownloads).toMatchObject({ custom: false, access: 'granted', path: join(userData, 'Downloads') });
    const own = await openPage(page, 'https://mine.example/');
    expect(startDownload(own.contents, 'mine.csv').asked).toBe(true);
    await page.browserUpdatePreferences({ askWhereToSave: false });
  });

  it('go to the folder of the app when the system denied the downloads folder, until access is checked again', async () => {
    const home = join(userData, 'home');
    vi.stubEnv('KIMI_CODE_HOME', home);
    const { contents } = await agentTab('https://denied.example/');
    saveBrowserDownloadsAccess('denied');
    const item = startDownload(contents, 'plan.csv');
    item.finish('completed');
    const folder = join(home, 'browser', 'downloads');
    expect(readFileSync(join(folder, 'plan.csv'), 'utf8')).toBe('a,b,c');
    expect((await page.browserGetData()).agentDownloads).toEqual({ path: folder, custom: false, fallback: true, access: 'denied' });
    expect((await page.browserCheckDownloadsAccess()).agentDownloads).toMatchObject({ path: join(userData, 'Downloads'), access: 'granted' });
    vi.unstubAllEnvs();
  });

  it('are the user\'s after the user answered the page, until the agent acts in it again', async () => {
    mkdirSync(join(userData, 'Downloads'), { recursive: true });
    const { contents } = await agentTab('https://shared.example/');
    await page.browserUpdatePreferences({ askWhereToSave: true });
    const allowed = desktop.partition('persist:kimi-browser').ask(contents, 'geolocation', { requestingUrl: 'https://shared.example/' });
    const [request] = await page.browserGetPermissionRequests();
    await page.browserResolvePermissionRequest({ requestId: request!.requestId, decision: 'allow-once' });
    expect(await allowed).toBe(true);
    expect(startDownload(contents, 'answered.csv').asked).toBe(true);
    expect(await run({ operation: 'page.text.snapshot', tabId: 'work' })).toMatchObject({ operation: 'page.text.snapshot' });
    expect(startDownload(contents, 'read.csv').asked).toBe(true);
    expect(await run({ operation: 'tab.stop_loading', tabId: 'work' })).toMatchObject({ ok: true });
    expect(startDownload(contents, 'acted.csv').asked).toBe(false);
    await page.browserUpdatePreferences({ askWhereToSave: false });
  });
});

describe('the agent moves between pages', () => {
  it('goes back, reloads, and reports when there is nothing to go back to', async () => {
    const { contents } = await agentTab('https://docs.example/one');
    expect(await run({ operation: 'tab.go_back', tabId: 'work' })).toMatchObject({ ok: false, error: { code: 'CANNOT_GO_BACK' } });
    expect(await run({ operation: 'tab.navigate', tabId: 'work', url: 'https://docs.example/two' })).toMatchObject({ ok: true, tab: { canGoBack: true } });
    expect(await run({ operation: 'tab.go_back', tabId: 'work' })).toMatchObject({ ok: true, tab: { url: 'https://docs.example/one', canGoForward: true } });
    expect(contents.reload).not.toHaveBeenCalled();
    expect(await run({ operation: 'tab.reload', tabId: 'work' })).toMatchObject({ ok: true, tab: { url: 'https://docs.example/one' } });
    expect(contents.reload).toHaveBeenCalledTimes(1);
  });

  it('tells the agent why a page did not open', async () => {
    const { contents } = await agentTab('https://ok.example/');
    contents.loadURL.mockImplementationOnce(async (url: string) => {
      contents.emit('did-start-loading');
      contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', url, true);
      contents.emit('did-stop-loading');
      throw new Error('ERR_NAME_NOT_RESOLVED');
    });
    expect(await run({ operation: 'tab.navigate', tabId: 'work', url: 'https://nowhere.example/' })).toMatchObject({ ok: false, error: { code: 'NAVIGATION_FAILED', message: 'ERR_NAME_NOT_RESOLVED' } });
    expect(await run({ operation: 'page.visual.press_key', tabId: 'work', keys: ['Enter'] })).toMatchObject({ ok: false, error: { code: 'PAGE_NOT_READY', message: 'ERR_NAME_NOT_RESOLVED' } });
    expect(input(contents)).toEqual([]);
  });

  it('waits for a slow page: gives up in time, stops when told to, and reports a page that broke', async () => {
    const { contents } = await agentTab('https://slow.example/');
    const startSlowLoad = () => { contents.loading = true; contents.emit('did-start-loading'); };
    startSlowLoad();
    expect(await run({ operation: 'tab.wait_for_load', tabId: 'work', state: 'complete', timeoutMs: 20 })).toMatchObject({ ok: false, error: { code: 'WAIT_TIMEOUT', message: 'Timed out waiting for browser complete.' } });

    const cancel = new AbortController();
    const cancelled = run({ operation: 'tab.wait_for_load', tabId: 'work', state: 'complete' }, cancel.signal);
    setImmediate(() => { cancel.abort(); });
    expect(await cancelled).toMatchObject({ ok: false, error: { code: 'OPERATION_ABORTED' } });

    const broken = run({ operation: 'tab.wait_for_load', tabId: 'work', state: 'complete' });
    setImmediate(() => { contents.emit('render-process-gone', {}, { reason: 'crashed' }); });
    expect(await broken).toMatchObject({ ok: false, error: { code: 'NAVIGATION_FAILED', message: 'The page process stopped unexpectedly.' } });

    startSlowLoad();
    expect(await run({ operation: 'tab.stop_loading', tabId: 'work' })).toMatchObject({ ok: true, tab: { loading: false } });
    expect(contents.stop).toHaveBeenCalledTimes(1);
    expect(await run({ operation: 'tab.wait_for_load', tabId: 'work', state: 'complete' })).toMatchObject({ ok: true, tab: { url: 'https://slow.example/' } });
  });

  it('hears at once that a copied tab could not open its page', async () => {
    const { tab, contents } = await agentTab('https://copied.example/');
    contents.entries[0] = { url: 'https://copied-gone.example/', title: 'Gone' };
    FakeContents.refuseRestore = 'https://copied-gone.example/';
    let open = () => {};
    FakeContents.restoring = new Promise((resolve) => { open = resolve; });
    const copy = newTabId();
    await page.browserClone(tab, copy);
    panel = { ...panel, tabs: [{ tabId: 'work', browserId: copy }] };
    page.browserSetControls(controls(copy, `session-${tab}`));
    const waiting = run({ operation: 'tab.wait_for_load', tabId: 'work', state: 'complete', timeoutMs: 1_000 });
    setImmediate(open);
    expect(await waiting).toMatchObject({ ok: false, error: { code: 'NAVIGATION_FAILED', message: 'Cannot open https://copied-gone.example/' } });
  });

  it('refuses input in a tab that has no page yet', async () => {
    const { tab } = await agentTab('https://first.example/');
    panel = { ...panel, tabs: [{ tabId: 'work', browserId: 'empty-tab' }, { tabId: 'other', browserId: tab }] };
    expect(await run({ operation: 'page.visual.type_text', tabId: 'work', text: 'hello' })).toMatchObject({ ok: false, error: { code: 'PAGE_NOT_READY', message: 'Browser tab has no loaded page.' } });
    expect(await run({ operation: 'page.dialog.respond', tabId: 'other', dialogId: 'dialog-1', accept: true })).toMatchObject({ ok: false, error: { code: 'TAB_NOT_ACTIVE' } });
    expect(await run({ operation: 'tab.wait_for_load', tabId: 'work', state: 'committed' })).toMatchObject({ ok: false, error: { code: 'NAVIGATION_FAILED', message: 'Browser tab is not ready.' } });
  });
});

describe('the app behind the agent', () => {
  it('stops waiting operations when the app window closes, and refuses new ones', async () => {
    await agentTab('https://closing.example/');
    stopPanel();
    const waiting = run({ operation: 'browser.get_state' });
    const { requestId } = win.webContents.messages('kimi:browser-automation-ui-request').at(-1)![0] as { requestId: number };
    desktop.sendAs(new FakeContents(), 'kimi:browser-automation-ui-response', { requestId, ok: true, state: panel });
    win.destroy();
    expect(await waiting).toMatchObject({ ok: false, error: { code: 'BROWSER_UNAVAILABLE', message: 'Browser renderer is unavailable.' } });
    expect(await run({ operation: 'browser.get_state' })).toMatchObject({ ok: false, error: { code: 'BROWSER_UNAVAILABLE' } });
    expect(await runBrowserAutomation({ protocol: 'kimi-browser/0', operation: 'browser.get_state' } as never)).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST', message: 'Unsupported Browser protocol version.' } });
  });

  it('follows the two agent switches in settings at once and only tells listeners about real changes', async () => {
    const agent: boolean[] = [];
    const subagent: boolean[] = [];
    const stops = [browserAgentControl.onDidChange(value => { agent.push(value); }), browserSubagentControl.onDidChange(value => { subagent.push(value); })];
    expect([browserAgentControl.enabled(), browserSubagentControl.enabled()]).toEqual([true, false]);
    await page.browserUpdatePreferences({ agentControl: false });
    await page.browserUpdatePreferences({ agentControl: false, subagentControl: true });
    await page.browserUpdatePreferences({ subagentControl: true });
    expect([browserAgentControl.enabled(), browserSubagentControl.enabled()]).toEqual([false, true]);
    expect([agent, subagent]).toEqual([[false], [true]]);
    for (const stop of stops) stop();
    await page.browserUpdatePreferences({ agentControl: true, subagentControl: false });
    expect([agent, subagent]).toEqual([[false], [true]]);
    expect((await page.browserGetData()).preferences).toMatchObject({ agentControl: true, subagentControl: false });
  });
});
