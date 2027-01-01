import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { MessageChannel } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Emitter } from '@moonshot-ai/agent-core-v2/_base/event';

import type { EngineHost } from '../../../src/engine/engine-host';
import { serveEngineBridge, type EngineStarter } from '../../../src/engine/host-bridge';
import { nodeMessagePort } from '../../../src/engine/rpc';

const { forkMock, logMock, appMock } = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    forkMock: vi.fn(),
    logMock: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    appMock: {
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(listener);
      }),
      off: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        listeners.get(event)?.delete(listener);
      }),
      emit: (event: string, ...args: unknown[]) => {
        for (const listener of listeners.get(event) ?? []) listener(...args);
      },
    },
  };
});

vi.mock('electron', () => ({ app: appMock, utilityProcess: { fork: forkMock } }));
vi.mock('../../../src/main/diagnostics/log', () => ({ log: logMock }));

import { ENGINE_START_TIMEOUT_MS, enginePreloads, startUtilityEngine } from '../../../src/main/server/engine-process';
import { ENGINE_SERVICE_NAME } from '../../../src/main/server/engine-mode';
import { createDesktopBrowserHost } from '../../../src/main/browser/browser-host';

const HOST_INFO = { packaged: false, version: '1.2.3', appPath: '/app', resourcesPath: '/app/resources', userDataPath: '/user-data', singleInstance: true };

class FakeUtilityProcess extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  pid: number | undefined = 4242;
  readonly channel = new MessageChannel();
  readonly kill = vi.fn(() => {
    this.exit(0);
    return true;
  });

  constructor() {
    super();
    const bridgeClosed = once(this.channel.port2, 'close');
    onTestFinished(async () => {
      this.exit(0);
      await bridgeClosed;
      if (this.stderr.listenerCount('data') > 0) throw new Error('The fake utility process still has stderr readers after exit');
    });
    this.channel.port1.on('message', (message) => this.emit('message', message));
    setImmediate(() => this.emit('spawn'));
  }

  postMessage(message: unknown): void {
    this.channel.port1.postMessage(message);
  }

  exit(code: number): void {
    if (this.pid === undefined) return;
    this.pid = undefined;
    this.stdout.end();
    this.stderr.end();
    this.channel.port1.close();
    this.emit('exit', code);
  }
}

function fakeEngine(calls: string[], flushTelemetry?: () => Promise<void>): EngineHost {
  const changed = new Emitter<void>();
  let shutdownOnce: Promise<void> | undefined;
  return {
    host: '127.0.0.1',
    port: 50999,
    deviceId: 'device-1',
    recoverHosts: () => {},
    imageMaxEdgePx: async () => 1568,
    sessionCount: async () => 0,
    wireTelemetry: async () => (flushTelemetry === undefined ? null : {
      shutdown: () => (shutdownOnce ??= (async () => {
        calls.push('telemetry flushes');
        await flushTelemetry();
      })()),
    }),
    trackedProcesses: () => [],
    onDidChangeTrackedProcesses: (listener) => changed.event(listener),
    killTrackedProcessesSync: () => { calls.push('engine kills its processes'); },
    close: async () => { calls.push('engine closes'); },
  };
}

let child: FakeUtilityProcess;

function spawnEngine(start: EngineStarter): void {
  child = new FakeUtilityProcess();
  serveEngineBridge(nodeMessagePort(child.channel.port2), start);
  forkMock.mockReturnValue(child);
}

function options() {
  return {
    info: HOST_INFO,
    authSecret: 'launch-secret',
    webAssetsDir: '/app/desktop-dist',
    corsOrigins: ['app://renderer'],
    port: 0,
    keptBrowserSessions: ['session-kept'],
    deps: {
      browser: createDesktopBrowserHost({ enabled: () => true, onDidChange: () => () => {} }),
      log: logMock,
      resolveProxy: vi.fn(),
      onSessionDeleted: vi.fn(),
      serverLog: vi.fn(),
    },
  };
}

beforeEach(() => {
  forkMock.mockReset();
  for (const fn of Object.values(logMock)) fn.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('startUtilityEngine', () => {
  it('starts the engine in a named utility process and returns its address', async () => {
    const start = vi.fn<EngineStarter>(async () => fakeEngine([]));
    spawnEngine(start);

    const engine = await startUtilityEngine(options());

    expect(forkMock).toHaveBeenCalledOnce();
    const [entry, args, forkOptions] = forkMock.mock.calls[0]!;
    expect(entry).toMatch(/engine\.cjs$/);
    expect(args).toEqual([]);
    expect(forkOptions).toMatchObject({ serviceName: ENGINE_SERVICE_NAME, stdio: ['ignore', 'ignore', 'pipe'] });
    expect(start).toHaveBeenCalledWith(
      { info: HOST_INFO, authSecret: 'launch-secret', webAssetsDir: '/app/desktop-dist', corsOrigins: ['app://renderer'], browserControlEnabled: true, keptBrowserSessions: ['session-kept'], port: 0, parentPid: process.pid, preloads: [] },
      expect.anything(),
    );
    expect({ host: engine.host, port: engine.port, deviceId: engine.deviceId }).toEqual({ host: '127.0.0.1', port: 50999, deviceId: 'device-1' });
  });

  it('writes the engine error output into the main log line by line', async () => {
    spawnEngine(async () => fakeEngine([]));
    await startUtilityEngine(options());

    child.stderr.write('(node) warning\nUncaught Error: boom\n');

    await expect.poll(() => logMock.warn.mock.calls.map(([line]) => line)).toEqual(['[engine] (node) warning', '[engine] Uncaught Error: boom']);
  });

  it('logs when the engine process is gone', async () => {
    spawnEngine(async () => fakeEngine([]));
    await startUtilityEngine(options());

    appMock.emit('child-process-gone', {}, { type: 'Utility', name: ENGINE_SERVICE_NAME, reason: 'oom', exitCode: 134 });

    expect(logMock.error).toHaveBeenCalledWith('[kimi-desktop] engine process gone: reason=oom exitCode=134');
  });

  it('reports an unexpected exit with the reason Chromium gives for it', async () => {
    spawnEngine(async () => fakeEngine([]));
    const engine = await startUtilityEngine(options());
    const exits: unknown[] = [];
    engine.onDidExit((exit) => exits.push(exit));

    appMock.emit('child-process-gone', {}, { type: 'Utility', name: ENGINE_SERVICE_NAME, reason: 'oom', exitCode: 134 });
    child.exit(134);

    await vi.waitFor(() => expect(exits).toEqual([{ code: 134, reason: 'oom', expected: false }]));
    expect(engine.pid).toBe(4242);
  });

  it('reports the reason Chromium gives right after the exit', async () => {
    spawnEngine(async () => fakeEngine([]));
    const engine = await startUtilityEngine(options());
    const exits: unknown[] = [];
    engine.onDidExit((exit) => exits.push(exit));

    child.exit(1);
    await Promise.resolve();
    await Promise.resolve();
    appMock.emit('child-process-gone', {}, { type: 'Utility', name: ENGINE_SERVICE_NAME, reason: 'killed', exitCode: 1 });

    await expect.poll(() => exits).toEqual([{ code: 1, reason: 'killed', expected: false }]);
  });

  it('reports the exit as expected after the app closes the engine', async () => {
    spawnEngine(async () => fakeEngine([]));
    const engine = await startUtilityEngine(options());
    const exits: unknown[] = [];
    engine.onDidExit((exit) => exits.push(exit));

    await engine.close();

    await vi.waitFor(() => expect(exits).toEqual([{ code: 0, reason: 'clean-exit', expected: true }]));
  });

  it('logs a fatal engine error and keeps running until the engine exits', async () => {
    spawnEngine(async () => fakeEngine([]));
    const engine = await startUtilityEngine(options());

    child.emit('error', 'FatalError', 'Reached heap limit', '{}');

    expect(logMock.error).toHaveBeenCalledWith('[kimi-desktop] engine process error: type=FatalError location=Reached heap limit');
    await expect(engine.sessionCount()).resolves.toBe(0);
  });

  it('reports a start failure when the engine exits before it is ready', async () => {
    spawnEngine(() => new Promise(() => {}));
    const starting = startUtilityEngine(options());
    await vi.waitFor(() => expect(forkMock).toHaveBeenCalledOnce());

    child.exit(1);

    await expect(starting).rejects.toThrow('The engine process did not start');
  });

  it('names a taken port in the start failure so the caller can pick another', async () => {
    spawnEngine(() => Promise.reject(Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:61234'), { code: 'EADDRINUSE' })));

    await expect(startUtilityEngine({ ...options(), port: 61234 })).rejects.toThrow(/EADDRINUSE/);
    expect(child.kill).toHaveBeenCalled();
  });

  it('ends the process and reports a start failure when the engine does not start in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    spawnEngine(() => new Promise(() => {}));
    const starting = startUtilityEngine(options());
    const failed = expect(starting).rejects.toThrow(`The engine process did not start: timed out after ${ENGINE_START_TIMEOUT_MS} ms`);

    await vi.advanceTimersByTimeAsync(ENGINE_START_TIMEOUT_MS);

    await failed;
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('closes the engine before it ends the process', async () => {
    const calls: string[] = [];
    spawnEngine(async () => fakeEngine(calls));
    const engine = await startUtilityEngine(options());
    child.kill.mockImplementation(() => {
      calls.push('process ends');
      child.exit(0);
      return true;
    });

    await engine.close();

    expect(calls).toEqual(['engine closes', 'engine kills its processes', 'process ends']);
  });

  it('flushes telemetry before closing the engine and ending the process', async () => {
    const calls: string[] = [];
    let release = (): void => {};
    spawnEngine(async () => fakeEngine(calls, () => new Promise<void>((resolve) => {
      release = () => {
        calls.push('telemetry flushed');
        resolve();
      };
    })));
    const engine = await startUtilityEngine(options());
    await engine.wireTelemetry({ deviceId: 'device-1', firstLaunch: false, onTrackReady: () => {} });
    child.kill.mockImplementation(() => {
      calls.push('process ends');
      child.exit(0);
      return true;
    });

    const closing = engine.close();
    await vi.waitFor(() => expect(calls).toContain('telemetry flushes'));
    expect(calls).not.toContain('engine closes');
    expect(child.kill).not.toHaveBeenCalled();

    release();
    await closing;

    expect(calls).toEqual(['telemetry flushes', 'telemetry flushed', 'engine closes', 'engine kills its processes', 'process ends']);
  });

  it('waits for an in-flight telemetry flush before closing the engine and ending the process', async () => {
    const calls: string[] = [];
    let release = (): void => {};
    spawnEngine(async () => fakeEngine(calls, () => new Promise<void>((resolve) => {
      release = () => {
        calls.push('telemetry flushed');
        resolve();
      };
    })));
    const engine = await startUtilityEngine(options());
    const telemetry = await engine.wireTelemetry({ deviceId: 'device-1', firstLaunch: false, onTrackReady: () => {} });
    child.kill.mockImplementation(() => {
      calls.push('process ends');
      child.exit(0);
      return true;
    });

    const flushing = telemetry!.shutdown();
    const closing = engine.close();
    await vi.waitFor(() => expect(calls).toContain('telemetry flushes'));
    expect(calls).not.toContain('engine closes');
    expect(child.kill).not.toHaveBeenCalled();

    release();
    await Promise.all([flushing, closing]);

    expect(calls).toEqual(['telemetry flushes', 'telemetry flushed', 'engine closes', 'engine kills its processes', 'process ends']);
  });

  it('closes the engine and ends the process when the telemetry flush fails', async () => {
    const calls: string[] = [];
    spawnEngine(async () => fakeEngine(calls, () => Promise.reject(new Error('flush failed'))));
    const engine = await startUtilityEngine(options());
    await engine.wireTelemetry({ deviceId: 'device-1', firstLaunch: false, onTrackReady: () => {} });
    child.kill.mockImplementation(() => {
      calls.push('process ends');
      child.exit(0);
      return true;
    });

    await engine.close();

    expect(calls).toEqual(['telemetry flushes', 'engine closes', 'engine kills its processes', 'process ends']);
  });

  it('ends the engine process first when a stuck quit kills the child processes', async () => {
    spawnEngine(async () => fakeEngine([]));
    const engine = await startUtilityEngine(options());

    engine.killTrackedProcessesSync();

    expect(child.kill).toHaveBeenCalledOnce();
  });
});

describe('enginePreloads', () => {
  it('passes the modules preloaded into the main process to the engine in development builds only', () => {
    const argv = ['/path/to/Electron', '-r', '/guard/network.ts', '--require', '/guard/browser.ts', '--require=/guard/other.ts', '/path/to/app', '--user-data-dir=/tmp/user-data'];

    expect(enginePreloads(argv, false)).toEqual(['/guard/network.ts', '/guard/browser.ts', '/guard/other.ts']);
    expect(enginePreloads(argv, true)).toEqual([]);
  });
});
