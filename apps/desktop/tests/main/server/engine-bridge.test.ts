import { EventEmitter } from 'node:events';
import { MessageChannel } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Emitter } from '@moonshot-ai/agent-core-v2/_base/event';
import type { ProcessTree } from '@moonshot-ai/agent-core-v2/os/interface/processTree';

import { createDesktopBrowserHost } from '../../../src/main/browser/browser-host';
import { resolveBrowserCdpTarget, runBrowserAutomation } from '../../../src/main/browser/browser-automation';
import type { DesktopBrowserAgentControl } from '../../../src/main/browser/browser-tool';
import { createRemoteEngineHost, serveMainBridge, TrackedProcessMirror } from '../../../src/main/server/engine-bridge';
import type { HostBrowserSubagentState } from '../../../src/engine/browser/browser-host-contract';
import type { EngineHost } from '../../../src/engine/engine-host';
import { bridgeEngineLog, serveEngineBridge } from '../../../src/engine/host-bridge';
import { nodeMessagePort } from '../../../src/engine/rpc';

vi.mock('../../../src/main/browser/browser-automation', () => ({
  isAgentLocalFileAddress: () => false,
  browserTakeoverRefusal: vi.fn(async () => undefined),
  resolveBrowserCdpTarget: vi.fn(),
  runBrowserAutomation: vi.fn(async (request: { operation: string }) => ({
    ok: true,
    operation: request.operation,
    browser: { available: true, panelVisible: false, activeTabId: null, visibleTabId: null, tabs: [] },
  })),
}));

class BridgeDebugger extends EventEmitter {
  attached = false;
  readonly attach = vi.fn(() => { this.attached = true; });
  readonly detach = vi.fn(() => { this.attached = false; this.emit('detach'); });
  readonly sendCommand = vi.fn(async (method: string) => ({ method }));
  isAttached(): boolean { return this.attached; }
}

class BridgeContents extends EventEmitter {
  readonly debugger = new BridgeDebugger();
  isDestroyed(): boolean { return false; }
}

const PROTOCOL = 'kimi.browser/1.0.0';

type Control = DesktopBrowserAgentControl & { set(enabled: boolean): void };

function createControl(initial = true): Control {
  let enabled = initial;
  const listeners = new Set<(enabled: boolean) => void>();
  return {
    enabled: () => enabled,
    onDidChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      enabled = next;
      for (const listener of listeners) listener(next);
    },
  };
}

type FakeEngine = EngineHost & { processes: ProcessTree[]; changeProcesses(processes: ProcessTree[]): void; readonly calls: string[] };

const BASH: ProcessTree = { pid: 4101, parentPid: 4000, startedAtMs: 1_000, shell: { path: 'C:\\Git\\bin\\bash.exe', id: 'shell-1' } };
const MCP: ProcessTree = { pid: 4102, parentPid: 4000, startedAtMs: 2_000 };

function fakeEngine(overrides: Partial<EngineHost> = {}): FakeEngine {
  const changed = new Emitter<void>();
  const calls: string[] = [];
  const engine: FakeEngine = {
    host: '127.0.0.1',
    port: 50123,
    deviceId: 'device-1',
    processes: [],
    calls,
    changeProcesses(processes: ProcessTree[]) {
      engine.processes = processes;
      changed.fire();
    },
    recoverHosts: () => { calls.push('recoverHosts'); },
    imageMaxEdgePx: async () => 1568,
    sessionCount: async () => 3,
    wireTelemetry: async () => null,
    trackedProcesses: () => engine.processes,
    onDidChangeTrackedProcesses: (listener: () => void) => changed.event(listener),
    killTrackedProcessesSync: () => { calls.push('killTrackedProcessesSync'); },
    close: async () => { calls.push('close'); },
    ...overrides,
  };
  return engine;
}

const channels: MessageChannel[] = [];

afterEach(() => {
  for (const channel of channels.splice(0)) {
    channel.port1.close();
    channel.port2.close();
  }
  vi.mocked(runBrowserAutomation).mockClear();
  vi.mocked(resolveBrowserCdpTarget).mockReset();
});

const HOST_INFO = { packaged: false, version: '1.2.3', appPath: '/app', resourcesPath: '/app/resources', userDataPath: '/user-data', singleInstance: true };

async function connect(engine: EngineHost = fakeEngine(), start = vi.fn(async () => engine)) {
  const channel = new MessageChannel();
  channels.push(channel);
  const control = createControl();
  const subagentControl = createControl();
  const browser = createDesktopBrowserHost(control, subagentControl);
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const killed: ProcessTree[] = [];
  const ended: ProcessTree[] = [];
  const deps = {
    browser,
    log,
    resolveProxy: vi.fn(async (url: string) => `PROXY proxy.test:8080 for ${url}`),
    onSessionDeleted: vi.fn(),
    serverLog: vi.fn(),
  };
  const main = serveMainBridge(nodeMessagePort(channel.port1), deps, new TrackedProcessMirror((tree) => killed.push(tree), async (tree) => { ended.push(tree); }));
  const engineSide = serveEngineBridge(nodeMessagePort(channel.port2), start);
  const address = await main.engine.request('start', [{ info: HOST_INFO, authSecret: 'launch-secret', corsOrigins: ['app://renderer'], browserControlEnabled: control.enabled(), keptBrowserSessions: [], port: 0, parentPid: 1, preloads: [] }]);
  const remote = createRemoteEngineHost(main, address);
  return { control, browser, deps, main, engineSide, remote, killed, ended, start, address };
}

function subagent(initial: HostBrowserSubagentState) {
  let current = initial;
  const changed = new Emitter<void>();
  return {
    agent: { agentId: 'worker', generation: 2, onDidChangeState: changed.event, state: () => current },
    set(next: HostBrowserSubagentState, announce = true) {
      current = next;
      if (announce) changed.fire();
    },
  };
}

function runRequest(turnId: number, signal = new AbortController().signal) {
  return {
    sessionId: 'session-1',
    args: { protocol: PROTOCOL, operation: 'browser.get_state' },
    run: { agentId: 'worker', generation: 2, turnId },
    signal,
    imageMaxEdgePx: 1568,
  };
}

describe('engine host bridge', () => {
  it('starts the engine once with the settings the main process sends and answers with its address', async () => {
    const { main, start, address } = await connect();

    const again = await main.engine.request('start', [{ info: HOST_INFO, authSecret: 'launch-secret', corsOrigins: [], browserControlEnabled: true, keptBrowserSessions: [], port: 0, parentPid: 1, preloads: [] }]);

    expect(address).toEqual({ host: '127.0.0.1', port: 50123, deviceId: 'device-1' });
    expect(again).toEqual(address);
    expect(start).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledWith(
      { info: HOST_INFO, authSecret: 'launch-secret', corsOrigins: ['app://renderer'], browserControlEnabled: true, keptBrowserSessions: [], port: 0, parentPid: 1, preloads: [] },
      expect.objectContaining({ main: expect.anything(), browser: expect.anything() }),
    );
  });

  it('applies the agent control switch from the start request to the engine browser', async () => {
    const control = createControl(false);
    const channel = new MessageChannel();
    channels.push(channel);
    const browser = createDesktopBrowserHost(control, createControl());
    const main = serveMainBridge(nodeMessagePort(channel.port1), { browser, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, resolveProxy: vi.fn(), onSessionDeleted: vi.fn(), serverLog: vi.fn() });
    const engineSide = serveEngineBridge(nodeMessagePort(channel.port2), async () => fakeEngine());

    await main.engine.request('start', [{ info: HOST_INFO, authSecret: 'launch-secret', corsOrigins: [], browserControlEnabled: control.enabled(), keptBrowserSessions: [], port: 0, parentPid: 1, preloads: [] }]);

    expect(engineSide.browser.allows('session-1')).toBe(false);
  });
  it('keeps the sessions the main process kept when an engine starts again with agent control off', async () => {
    const channel = new MessageChannel();
    channels.push(channel);
    const browser = createDesktopBrowserHost(createControl(false), createControl());
    const main = serveMainBridge(nodeMessagePort(channel.port1), { browser, log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, resolveProxy: vi.fn(), onSessionDeleted: vi.fn(), serverLog: vi.fn() });
    const engineSide = serveEngineBridge(nodeMessagePort(channel.port2), async () => fakeEngine());

    await main.engine.request('start', [{ info: HOST_INFO, authSecret: 'launch-secret', corsOrigins: [], browserControlEnabled: false, keptBrowserSessions: ['session-kept'], port: 0, parentPid: 1, preloads: [] }]);

    expect([engineSide.browser.allows('session-kept'), engineSide.browser.allows('session-other')]).toEqual([true, false]);
  });

  it('finishes the subagent browser runs of an engine whose connection is gone', async () => {
    const { browser, engineSide } = await connect();
    const closeSubagent = vi.spyOn(browser, 'closeSubagent');
    engineSide.browser.attachSubagent('session-1', subagent({ running: true, turnId: 3, eligible: true }).agent);
    await expect.poll(() => browser.runs.resolve('session-1', { agentId: 'worker', generation: 2, turnId: 3 })).not.toBeNull();

    engineSide.main.close();

    await expect.poll(() => closeSubagent.mock.calls).toEqual([['session-1', 'worker', 2]]);
  });

  it('reports how long the engine event loop was blocked', async () => {
    const { main } = await connect();

    await expect.poll(() => main.engine.request('eventLoopDelay', [])).toEqual({ p99Ms: expect.any(Number), maxMs: expect.any(Number) });
  });

  it('lets a subagent use the browser in the turn it has just started', async () => {
    const { engineSide } = await connect();
    const worker = subagent({ running: false, eligible: true, profile: 'coder' });
    engineSide.browser.attachSubagent('session-1', worker.agent);
    worker.set({ running: true, turnId: 7, eligible: true, profile: 'coder' });

    const result = await engineSide.browser.run(runRequest(7));

    expect(result.isError).toBe(false);
    expect(runBrowserAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'browser.get_state' }), expect.any(AbortSignal), 'session-1',
      expect.objectContaining({ run: { agentId: 'worker', generation: 2, turnId: 7 }, profile: 'coder' }),
      1568,
    );
  });

  it('sends the subagent state with each browser call, so the main process sees the live turn', async () => {
    const { engineSide } = await connect();
    const worker = subagent({ running: false, eligible: true });
    engineSide.browser.attachSubagent('session-1', worker.agent);
    worker.set({ running: true, turnId: 9, eligible: true }, false);

    const result = await engineSide.browser.run(runRequest(9));

    expect(result.isError).toBe(false);
    expect(runBrowserAutomation).toHaveBeenCalledOnce();
  });

  it('refuses a subagent browser call from a turn that has already ended', async () => {
    const { engineSide } = await connect();
    const worker = subagent({ running: true, turnId: 4, eligible: true });
    engineSide.browser.attachSubagent('session-1', worker.agent);
    worker.set({ running: false, eligible: true });
    engineSide.browser.finishSubagentTurn('session-1', { agentId: 'worker', generation: 2, turnId: 4 });

    const result = await engineSide.browser.run(runRequest(4));

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('mcp__desktop_browser__run');
  });

  it('stops a running subagent browser operation once the subagent turn ends in the engine', async () => {
    const { engineSide } = await connect();
    const worker = subagent({ running: true, turnId: 5, eligible: true });
    engineSide.browser.attachSubagent('session-1', worker.agent);
    let controller: { assertActive(): void } | undefined;
    vi.mocked(runBrowserAutomation).mockImplementationOnce((_request, _signal, _sessionId, run) => {
      controller = run as { assertActive(): void };
      return new Promise(() => {});
    });
    engineSide.browser.run(runRequest(5)).catch(() => {});
    await expect.poll(() => controller).toBeDefined();

    worker.set({ running: false, eligible: true });

    await expect.poll(() => {
      try {
        controller?.assertActive();
        return 'active';
      } catch (error) {
        return (error as { code?: string }).code;
      }
    }).toBe('BROWSER_SUBAGENT_UNAVAILABLE');
  });

  it('aborts the main-process browser operation when the engine cancels the call', async () => {
    const { engineSide } = await connect();
    let mainSignal: AbortSignal | undefined;
    vi.mocked(runBrowserAutomation).mockImplementationOnce((_request, signal) => {
      mainSignal = signal;
      return new Promise(() => {});
    });
    const controller = new AbortController();
    const running = engineSide.browser.run({ ...runRequest(1, controller.signal), run: undefined });
    await expect.poll(() => mainSignal).toBeDefined();

    controller.abort(new Error('turn cancelled'));

    await expect(running).rejects.toThrow('turn cancelled');
    await expect.poll(() => mainSignal?.aborted).toBe(true);
  });

  it('follows the main-process agent control switch in the engine and keeps sessions that already used the browser', async () => {
    const { control, browser, engineSide } = await connect();
    const availability = vi.fn();
    engineSide.browser.onDidChangeAvailability(availability);

    control.set(false);
    await expect.poll(() => engineSide.browser.allows('session-1')).toBe(false);
    expect(availability).toHaveBeenCalledOnce();

    engineSide.browser.keepSession('session-1');
    expect(engineSide.browser.allows('session-1')).toBe(true);
    await expect.poll(() => browser.allows('session-1')).toBe(true);

    control.set(true);
    await expect.poll(() => availability.mock.calls.length).toBe(2);
    control.set(false);
    await expect.poll(() => availability.mock.calls.length).toBe(3);
    expect([engineSide.browser.allows('session-1'), browser.allows('session-1')]).toEqual([false, false]);
  });

  it('hands main-process telemetry events to the engine appender once telemetry is on', async () => {
    const track = vi.fn();
    const shutdown = vi.fn(async () => {});
    const { remote } = await connect(fakeEngine({
      wireTelemetry: async ({ onTrackReady }) => {
        onTrackReady(track);
        return { shutdown };
      },
    }));

    const telemetry = await remote.wireTelemetry({
      deviceId: 'device-1',
      firstLaunch: false,
      onTrackReady: (send) => send('window_lifecycle', { action: 'shown', theme: 'dark' }),
    });
    await expect.poll(() => track.mock.calls).toEqual([['window_lifecycle', { action: 'shown', theme: 'dark' }]]);
    await telemetry?.shutdown();

    expect(shutdown).toHaveBeenCalledOnce();
  });

  it('reports telemetry as off when the engine leaves it off', async () => {
    const { remote } = await connect(fakeEngine({ wireTelemetry: async () => null }));
    const onTrackReady = vi.fn();

    await expect(remote.wireTelemetry({ deviceId: 'device-1', firstLaunch: true, onTrackReady })).resolves.toBeNull();
    expect(onTrackReady).not.toHaveBeenCalled();
  });

  it('mirrors the processes the engine tracks and kills them from the main process', async () => {
    const engine = fakeEngine();
    engine.processes = [BASH];
    const { remote, killed } = await connect(engine);
    await expect.poll(() => remote.trackedProcesses()).toEqual([BASH]);

    engine.changeProcesses([BASH, MCP]);
    await expect.poll(() => remote.trackedProcesses()).toEqual([BASH, MCP]);
    remote.killTrackedProcessesSync();

    expect(killed).toEqual([BASH, MCP]);
    expect(remote.trackedProcesses()).toEqual([]);
  });

  it('kills the mirrored processes without blocking the main process', async () => {
    const engine = fakeEngine();
    engine.processes = [BASH, MCP];
    const { remote, killed, ended } = await connect(engine);
    await expect.poll(() => remote.trackedProcesses()).toEqual([BASH, MCP]);

    await remote.killTrackedProcesses();

    expect({ killed, ended, left: remote.trackedProcesses() }).toEqual({ killed: [], ended: [BASH, MCP], left: [] });
  });

  it('still kills a process synchronously while its asynchronous kill is running', () => {
    const killed: ProcessTree[] = [];
    const mirror = new TrackedProcessMirror((tree) => killed.push(tree), () => new Promise<void>(() => {}));
    mirror.update([BASH]);

    void mirror.killAll();
    mirror.killAllSync();

    expect(killed).toEqual([BASH]);
  });

  it('closes the engine and then kills its processes when the main process closes it', async () => {
    const engine = fakeEngine();
    const { remote } = await connect(engine);

    await remote.close();

    expect(engine.calls).toEqual(['close', 'killTrackedProcessesSync']);
  });

  it('routes engine logs, server logs, proxy lookups and session deletions to the main process', async () => {
    const { deps, engineSide } = await connect();
    const log = bridgeEngineLog(engineSide.main);

    log.warn('Windows Bash selection failed');
    engineSide.main.notify('serverLog', { level: 'error', message: 'ws upgrade rejected' });
    engineSide.main.notify('sessionDeleted', 'session-9');
    const proxy = await engineSide.main.request('resolveProxy', ['https://feedback.example.test/upload']);

    expect(proxy).toBe('PROXY proxy.test:8080 for https://feedback.example.test/upload');
    expect(deps.log.warn).toHaveBeenCalledWith('Windows Bash selection failed');
    expect(deps.serverLog).toHaveBeenCalledWith({ level: 'error', message: 'ws upgrade rejected' });
    expect(deps.onSessionDeleted).toHaveBeenCalledWith('session-9');
  });

  it('answers session counts, the image size limit and host recovery from the engine', async () => {
    const engine = fakeEngine();
    const { remote } = await connect(engine);

    await expect(Promise.all([remote.sessionCount(), remote.imageMaxEdgePx()])).resolves.toEqual([3, 1568]);
    remote.recoverHosts();
    await expect.poll(() => engine.calls).toEqual(['recoverHosts']);
  });

  it('bridges Node REPL CDP requests from the engine to main-process brokers and back', async () => {
    const { control, engineSide } = await connect();
    const contents = new BridgeContents();
    vi.mocked(resolveBrowserCdpTarget).mockResolvedValue({
      browserId: 'browser-1',
      webContents: contents as never,
      assertControl: vi.fn(),
    });

    const received: Array<Record<string, unknown>> = [];
    const channel = engineSide.nodeReplBrowser('session-1', (message) => { received.push(message); });
    channel.handle({ type: 'browser', id: 1, op: 'send', tabId: 'tab-1', method: 'Runtime.evaluate', params: { expression: '1' } });
    await expect.poll(() => received.find((message) => message['id'] === 1)).toMatchObject({
      ok: true,
      value: { method: 'Runtime.evaluate' },
    });
    expect(contents.debugger.sendCommand).toHaveBeenCalledWith('Runtime.evaluate', { expression: '1' });

    channel.handle({ type: 'browser', id: 2, op: 'send', tabId: 'tab-1', method: 'Network.getCookies' });
    await expect.poll(() => received.find((message) => message['id'] === 2)).toMatchObject({
      ok: false,
      code: 'CDP_METHOD_BLOCKED',
    });

    control.set(false);
    channel.handle({ type: 'browser', id: 3, op: 'tabs' });
    await expect.poll(() => received.find((message) => message['id'] === 3)).toMatchObject({
      ok: false,
      code: 'CONTROL_DISABLED',
    });
    control.set(true);

    channel.handle({ type: 'browser', id: 4, op: 'subscribe', tabId: 'tab-1', method: 'Page.loadEventFired' });
    await expect.poll(() => received.find((message) => message['id'] === 4)).toMatchObject({ ok: true });
    channel.dispose();
    await expect.poll(() => contents.debugger.detach).toHaveBeenCalledTimes(1);
    expect(contents.debugger.listenerCount('message')).toBe(0);

    const before = received.length;
    channel.handle({ type: 'browser', id: 5, op: 'send', tabId: 'tab-1', method: 'Runtime.evaluate' });
    await engineSide.main.request('resolveProxy', ['https://barrier.test/']);
    expect(received.length).toBe(before);
  });

  it('disposes main-process Node REPL brokers when the engine connection closes', async () => {
    const { engineSide } = await connect();
    const first = new BridgeContents();
    const second = new BridgeContents();
    vi.mocked(resolveBrowserCdpTarget).mockImplementation(async (sessionId) => ({
      browserId: sessionId === 'session-1' ? 'browser-1' : 'browser-2',
      webContents: (sessionId === 'session-1' ? first : second) as never,
      assertControl: vi.fn(),
    }));

    const firstReplies: Array<Record<string, unknown>> = [];
    const secondReplies: Array<Record<string, unknown>> = [];
    const firstChannel = engineSide.nodeReplBrowser('session-1', (message) => { firstReplies.push(message); });
    const secondChannel = engineSide.nodeReplBrowser('session-2', (message) => { secondReplies.push(message); });

    firstChannel.handle({ type: 'browser', id: 1, op: 'send', tabId: 'tab-1', method: 'Runtime.evaluate' });
    secondChannel.handle({ type: 'browser', id: 1, op: 'send', tabId: 'tab-2', method: 'Runtime.evaluate' });
    await expect.poll(() => first.debugger.listenerCount('message')).toBe(1);
    await expect.poll(() => second.debugger.listenerCount('message')).toBe(1);
    await expect.poll(() => firstReplies.length).toBe(1);
    await expect.poll(() => secondReplies.length).toBe(1);

    engineSide.main.close();

    await expect.poll(() => first.debugger.detach).toHaveBeenCalledTimes(1);
    await expect.poll(() => second.debugger.detach).toHaveBeenCalledTimes(1);
    expect(first.debugger.listenerCount('message')).toBe(0);
    expect(second.debugger.listenerCount('message')).toBe(0);
  });
});
