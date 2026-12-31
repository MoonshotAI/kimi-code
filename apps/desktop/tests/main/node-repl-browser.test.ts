import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { ensureBrowserDebugger, releaseBrowserDebugger } from '../../src/main/browser/browser-debugger';
import {
  NodeReplBrowserBroker,
  checkNodeReplCdpMethod,
  scrubNodeReplCdpValue,
  type NodeReplBrowserHost,
} from '../../src/main/browser/node-repl-browser';
import { createLocalNodeReplBrowserChannel } from '../../src/main/browser/node-repl-browser-host';
import type { DesktopBrowserHost } from '../../src/main/browser/browser-host';
import type { BrowserRunResult } from '../../src/shared/browser-automation';
import { NodeReplProcess } from '../../src/engine/node-repl/node-repl';

const browserAutomationMocks = vi.hoisted(() => ({
  runBrowserAutomation: vi.fn(),
  resolveBrowserCdpTarget: vi.fn(),
}));

vi.mock('../../src/main/browser/browser-automation', () => ({
  isAgentLocalFileAddress: () => false,
  runBrowserAutomation: browserAutomationMocks.runBrowserAutomation,
  resolveBrowserCdpTarget: browserAutomationMocks.resolveBrowserCdpTarget,
}));

class FakeDebugger extends EventEmitter {
  attached = false;
  readonly attach = vi.fn((_version?: string) => { this.attached = true; });
  readonly detach = vi.fn(() => { this.attached = false; this.emit('detach'); });
  readonly sendCommand = vi.fn(async (method: string, _params?: Record<string, unknown>): Promise<unknown> => (method === 'Runtime.evaluate' ? { result: { value: 'Hello' } } : {}));
  isAttached(): boolean { return this.attached; }
}

class FakeContents extends EventEmitter {
  readonly debugger = new FakeDebugger();
  isDestroyed(): boolean { return false; }
}

function setup() {
  const contents = new FakeContents();
  const webContents = contents as unknown as WebContents;
  const control = { taken: false, listeners: new Set<() => void>() };
  const noteAction = vi.fn();
  const dialogs = new Set<(dialog: { dialogId: string; kind: string }) => void>();
  const onDialog = (listener: (dialog: { dialogId: string; kind: string }) => void): (() => void) => {
    dialogs.add(listener);
    return () => { dialogs.delete(listener); };
  };
  const assertControl = (): void => {
    if (control.taken) throw Object.assign(new Error('The user has manually taken over the browser.'), { code: 'BROWSER_USER_TAKEOVER' });
  };
  const host: NodeReplBrowserHost = {
    allows: () => true,
    run: vi.fn(async (request) => ({ ok: true, operation: request['operation'] as 'browser.get_state' })),
    target: vi.fn(async (tabId) => {
      if (tabId !== 'tab-1') throw Object.assign(new Error(`Browser tab "${tabId}" does not exist.`), { code: 'TAB_NOT_FOUND' });
      assertControl();
      return { webContents, assertControl, noteAction, onDialog };
    }),
    observeControls: (listener) => {
      control.listeners.add(listener);
      return () => { control.listeners.delete(listener); };
    },
  };
  const posted: Array<Record<string, unknown>> = [];
  const broker = new NodeReplBrowserBroker(host, (message) => { posted.push(message); });
  let id = 0;
  const call = async (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const requestId = ++id;
    broker.handle({ type: 'browser', id: requestId, op, tabId: 'tab-1', ...args });
    await vi.waitFor(() => { expect(posted.some((message) => message['id'] === requestId)).toBe(true); });
    return posted.find((message) => message['id'] === requestId)!;
  };
  const takeOver = (): void => {
    control.taken = true;
    for (const listener of control.listeners) listener();
  };
  const openDialog = (dialog: { dialogId: string; kind: string }): void => {
    for (const listener of dialogs) listener(dialog);
  };
  return { contents, webContents, broker, host, call, posted, takeOver, control, noteAction, openDialog, dialogs };
}

afterEach(() => {
  vi.restoreAllMocks();
  browserAutomationMocks.runBrowserAutomation.mockReset();
  browserAutomationMocks.resolveBrowserCdpTarget.mockReset();
});

it('allows page domains and rejects cookie, storage, file and cross-target methods by name', () => {
  for (const method of ['Runtime.evaluate', 'Page.enable', 'DOM.getDocument', 'Network.getResponseBody', 'Emulation.setTimezoneOverride']) {
    expect(checkNodeReplCdpMethod(method)).toBeUndefined();
  }
  for (const method of ['Network.getCookies', 'Network.setCookie', 'Storage.getCookies', 'DOMStorage.getDOMStorageItems', 'IndexedDB.requestData', 'Target.createTarget', 'Browser.close', 'DOM.setFileInputFiles', 'Page.setDownloadBehavior', 'Page.navigate', 'Fetch.enable', 'Emulation.setDeviceMetricsOverride', 'SystemInfo.getInfo']) {
    expect(checkNodeReplCdpMethod(method)).toMatchObject({ code: 'CDP_METHOD_BLOCKED', message: expect.stringContaining(`CDP method ${method} is blocked`) });
  }
});

it('strips secret headers and cookie metadata from network values', () => {
  expect(scrubNodeReplCdpValue({
    headers: { Cookie: 'a=1', 'set-cookie': 'b=2', Authorization: 'token', 'Content-Type': 'text/plain' },
    extraHeaders: [{ name: 'Proxy-Authorization', value: 'p' }, { name: 'Accept', value: '*/*' }],
    associatedCookies: [{ name: 'a' }],
    requestHeadersText: 'Cookie: a=1',
    nested: [{ cookiePartitionKey: { topLevelSite: 'x' } }],
  })).toEqual({
    headers: { 'Content-Type': 'text/plain' },
    extraHeaders: [{ name: 'Accept', value: '*/*' }],
    nested: [{}],
  });
});

it('refuses browser operations when agent browser control is disabled', async () => {
  const { host, broker, posted } = setup();
  vi.spyOn(host, 'allows').mockReturnValue(false);
  broker.handle({ type: 'browser', id: 7, op: 'tabs' });
  await vi.waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]).toMatchObject({ type: 'browser-reply', id: 7, ok: false, code: 'CONTROL_DISABLED' });
});

it('sends commands and relays subscribed events, with cookies removed from network data', async () => {
  const { contents, call, posted } = setup();
  expect(await call('send', { method: 'Runtime.evaluate', params: { expression: 'document.body.innerText', returnByValue: true } }))
    .toMatchObject({ ok: true, value: { result: { value: 'Hello' } } });
  expect(contents.debugger.attach).toHaveBeenCalledTimes(1);

  expect(await call('send', { method: 'Network.getAllCookies' })).toMatchObject({ ok: false, code: 'CDP_METHOD_BLOCKED', message: expect.stringContaining('Network.getAllCookies') });
  expect(contents.debugger.sendCommand).not.toHaveBeenCalledWith('Network.getAllCookies', expect.anything());
  expect(await call('subscribe', { method: 'Network.requestWillBeSentExtraInfo' })).toMatchObject({ ok: false, code: 'CDP_METHOD_BLOCKED' });

  expect(await call('subscribe', { method: 'Page.loadEventFired' })).toMatchObject({ ok: true });
  expect(await call('subscribe', { method: 'Network.responseReceived' })).toMatchObject({ ok: true });
  contents.debugger.emit('message', {}, 'Page.loadEventFired', { timestamp: 1 });
  contents.debugger.emit('message', {}, 'Page.frameNavigated', { frame: {} });
  contents.debugger.emit('message', {}, 'Page.loadEventFired', { timestamp: 2 }, 'child-session');
  contents.debugger.emit('message', {}, 'Network.responseReceived', { response: { headers: { 'Set-Cookie': 'sid=1', 'Content-Type': 'text/html' }, requestHeadersText: 'Cookie: sid=1' } });
  expect(posted.filter((message) => message['type'] === 'browser-event')).toEqual([
    { type: 'browser-event', tabId: 'tab-1', method: 'Page.loadEventFired', params: { timestamp: 1 } },
    { type: 'browser-event', tabId: 'tab-1', method: 'Network.responseReceived', params: { response: { headers: { 'Content-Type': 'text/html' } } } },
  ]);
});

it('rejects pending and later commands after a user takeover without stopping the broker', async () => {
  const { contents, call, posted, takeOver, control } = setup();
  expect(await call('subscribe', { method: 'Page.loadEventFired' })).toMatchObject({ ok: true });
  contents.debugger.sendCommand.mockImplementationOnce(() => new Promise(() => {}));
  const pending = call('send', { method: 'Runtime.evaluate', params: { expression: 'new Promise(() => {})', awaitPromise: true } });
  await vi.waitFor(() => { expect(contents.debugger.sendCommand).toHaveBeenCalled(); });
  takeOver();
  expect(await pending).toMatchObject({ ok: false, code: 'BROWSER_USER_TAKEOVER' });
  contents.debugger.emit('message', {}, 'Page.loadEventFired', { timestamp: 1 });
  expect(posted.some((message) => message['type'] === 'browser-event')).toBe(false);
  expect(await call('send', { method: 'Runtime.evaluate', params: { expression: '1' } })).toMatchObject({ ok: false, code: 'BROWSER_USER_TAKEOVER' });
  control.taken = false;
  expect(await call('send', { method: 'Runtime.evaluate', params: { expression: '1' } })).toMatchObject({ ok: true });
  contents.debugger.emit('message', {}, 'Page.loadEventFired', { timestamp: 2 });
  expect(posted.some((message) => message['type'] === 'browser-event')).toBe(false);
});

it('marks page actions as agent actions and stops waiting when the page opens a dialog', async () => {
  const { contents, call, noteAction, openDialog, dialogs } = setup();
  expect(await call('send', { method: 'DOM.getDocument' })).toMatchObject({ ok: true });
  expect(noteAction).not.toHaveBeenCalled();
  contents.debugger.sendCommand.mockImplementationOnce(() => new Promise(() => {}));
  const pending = call('send', { method: 'Runtime.evaluate', params: { expression: 'alert(1)' } });
  await vi.waitFor(() => { expect(dialogs.size).toBe(1); });
  expect(noteAction).toHaveBeenCalledTimes(1);
  openDialog({ dialogId: 'dialog-1', kind: 'alert' });
  expect(await pending).toMatchObject({ ok: false, code: 'DIALOG_OPEN', message: expect.stringContaining('dialogId dialog-1') });
  expect(dialogs.size).toBe(0);
});

it('undoes state from commands that finish after the broker is disposed', async () => {
  const { contents, webContents, broker } = setup();
  ensureBrowserDebugger(webContents, 'device');
  const finish: Array<(value: unknown) => void> = [];
  contents.debugger.sendCommand.mockImplementation(() => new Promise((resolve) => { finish.push(resolve); }));
  broker.handle({ type: 'browser', id: 1, op: 'send', tabId: 'tab-1', method: 'Emulation.setTimezoneOverride', params: { timezoneId: 'Asia/Tokyo' } });
  broker.handle({ type: 'browser', id: 2, op: 'send', tabId: 'tab-1', method: 'Page.addScriptToEvaluateOnNewDocument', params: { source: '1' } });
  await vi.waitFor(() => { expect(finish).toHaveLength(2); });
  broker.dispose();
  contents.debugger.sendCommand.mockImplementation(async () => ({}));
  finish[0]!({});
  finish[1]!({ identifier: 'script-1' });
  await vi.waitFor(() => {
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith('Emulation.setTimezoneOverride', { timezoneId: '' });
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith('Page.removeScriptToEvaluateOnNewDocument', { identifier: 'script-1' });
  });
  releaseBrowserDebugger(webContents, 'device');
});

it('shares the debugger with device mode and undoes its own state on dispose', async () => {
  const { contents, webContents, broker, call } = setup();
  ensureBrowserDebugger(webContents, 'device');
  for (const method of ['Runtime.enable', 'Page.enable', 'Emulation.setTimezoneOverride']) {
    expect(await call('send', { method, params: method === 'Emulation.setTimezoneOverride' ? { timezoneId: 'Asia/Tokyo' } : {} })).toMatchObject({ ok: true });
  }
  expect(contents.debugger.attach).toHaveBeenCalledTimes(1);
  expect(contents.debugger.listenerCount('message')).toBe(1);
  contents.debugger.sendCommand.mockClear();

  broker.dispose();
  expect(contents.debugger.detach).not.toHaveBeenCalled();
  expect(contents.debugger.listenerCount('message')).toBe(0);
  expect(contents.debugger.sendCommand.mock.calls.map(([method]) => method).sort()).toEqual(['Emulation.setTimezoneOverride', 'Runtime.disable']);
  releaseBrowserDebugger(webContents, 'device');
  expect(contents.debugger.detach).toHaveBeenCalledTimes(1);

  const alone = setup();
  expect(await alone.call('send', { method: 'Runtime.evaluate', params: { expression: '1' } })).toMatchObject({ ok: true });
  alone.broker.dispose();
  expect(alone.contents.debugger.detach).toHaveBeenCalledTimes(1);
});

it('bridges a live REPL worker to the in-process broker in inline mode and cleans it up on reset', async () => {
  const contents = new FakeContents();
  contents.debugger.sendCommand.mockImplementation(async (method: string) => {
    if (method === 'Runtime.evaluate') return { result: { type: 'string', value: 'inline-dom' } };
    if (method === 'Network.getResponseBody') return { body: 'payload', headers: { Cookie: 'sid=1', 'Content-Type': 'text/plain' } };
    return {};
  });
  const webContents = contents as unknown as WebContents;
  browserAutomationMocks.resolveBrowserCdpTarget.mockResolvedValue({
    browserId: 'b-1',
    webContents,
    assertControl: vi.fn(),
  });
  const tabSnapshot = {
    tabId: 'tab-1', browserId: 'b-1', url: 'https://example.com/', title: 'Example', loading: false, active: true, visible: true,
    canGoBack: false, canGoForward: false, generation: 1,
  };
  browserAutomationMocks.runBrowserAutomation.mockImplementation(async (request: { operation: string }) => ({
    ok: true,
    operation: request.operation,
    tab: tabSnapshot,
    browser: { available: true, panelVisible: true, activeTabId: 'tab-1', visibleTabId: 'tab-1', tabs: [tabSnapshot] },
  } as unknown as BrowserRunResult));
  const desktopBrowser = { allows: () => true } as unknown as DesktopBrowserHost;

  const workerPath = fileURLToPath(new URL('../../src/engine/node-repl/node-repl-worker.ts', import.meta.url));
  const repl = new NodeReplProcess({
    cwd: () => process.cwd(),
    workerPath,
    execPath: process.execPath,
    browser: (post) => createLocalNodeReplBrowserChannel(desktopBrowser, 'session-1', post),
  });
  try {
    const result = await repl.run(`
      const tab = await browser.open('https://example.com');
      const evaluated = await tab.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true });
      const body = await tab.send('Network.getResponseBody', { requestId: 'req-1' });
      let blocked;
      try { await tab.send('Network.getCookies'); } catch (error) { blocked = error.code; }
      ({ text: evaluated.result.value, body, blocked, hasEnv: 'KIMI_NODE_REPL_BROWSER' in process.env })`, { timeoutMs: 10_000 });
    expect(result.outcome).toBe('ok');
    expect(result.value).toContain("text: 'inline-dom'");
    expect(result.value).toContain("body: 'payload'");
    expect(result.value).not.toContain('sid=1');
    expect(result.value).toContain("'Content-Type': 'text/plain'");
    expect(result.value).toContain("blocked: 'CDP_METHOD_BLOCKED'");
    expect(result.value).toContain('hasEnv: false');
    expect(contents.debugger.detach).not.toHaveBeenCalled();

    await repl.reset();
    expect(contents.debugger.detach).toHaveBeenCalledTimes(1);
    expect(contents.debugger.listenerCount('message')).toBe(0);
  } finally {
    repl.dispose();
  }
}, 30_000);
