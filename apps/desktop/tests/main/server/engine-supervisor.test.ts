import { afterEach, describe, expect, it, vi } from 'vitest';
import { Emitter } from '@moonshot-ai/agent-core-v2/_base/event';
import type { ProcessTree } from '@moonshot-ai/agent-core-v2/os/interface/processTree';

import type { EngineAddress } from '../../../src/engine/host-bridge';
import type { EngineTelemetryOptions } from '../../../src/engine/telemetry';
import type { UtilityEngine, UtilityEngineExit } from '../../../src/main/server/engine-process';
import {
  ENGINE_MAX_RESTARTS,
  ENGINE_STABLE_UPTIME_MS,
  startSupervisedEngine,
  type EngineSupervisorDeps,
} from '../../../src/main/server/engine-supervisor';

class FakeEngine implements UtilityEngine {
  readonly host = '127.0.0.1';
  readonly deviceId = 'device-1';
  readonly exits = new Emitter<UtilityEngineExit>();
  readonly track = vi.fn();
  readonly telemetryShutdown = vi.fn(async () => {});
  readonly wireTelemetry = vi.fn(async (options: EngineTelemetryOptions) => {
    options.onTrackReady(this.track);
    return { shutdown: this.telemetryShutdown };
  });
  readonly killTrackedProcessesSync = vi.fn();
  readonly killTrackedProcesses = vi.fn(async () => {});
  readonly close = vi.fn(async () => {});
  readonly recoverHosts = vi.fn();

  constructor(readonly port: number, readonly pid: number) {}

  imageMaxEdgePx = async (): Promise<number> => 1568;
  sessionCount = async (): Promise<number> => 0;
  eventLoopDelay = async () => ({ p99Ms: 3, maxMs: 9 });
  trackedProcesses = (): readonly ProcessTree[] => [];
  onDidChangeTrackedProcesses = () => ({ dispose: () => {} });
  onDidExit = (listener: (exit: UtilityEngineExit) => void) => this.exits.event(listener);

  crash(reason = 'crashed', code = 1): void {
    this.exits.fire({ code, reason, expected: false });
  }
}

function supervisor(overrides: Partial<EngineSupervisorDeps> = {}) {
  const engines: FakeEngine[] = [];
  let nextPort = 50001;
  let nextPid = 7001;
  let clock = 0;
  const reportExit = vi.fn();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const start = vi.fn(async ({ port }: { port: number }) => {
    const engine = new FakeEngine(port === 0 ? nextPort++ : port, nextPid++);
    engines.push(engine);
    return engine;
  });
  const deps: EngineSupervisorDeps = {
    start,
    port: 0,
    keptBrowserSessions: () => ['session-kept'],
    reportExit,
    workingSetBytes: () => 200 * 1024 * 1024,
    log,
    now: () => clock,
    ...overrides,
  };
  return {
    deps,
    engines,
    start,
    reportExit,
    log,
    advance(ms: number) {
      clock += ms;
    },
  };
}

function nextRestart(engine: { onDidRestart(listener: (address: EngineAddress) => void): unknown }): Promise<EngineAddress> {
  return new Promise((resolve) => engine.onDidRestart(resolve));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('startSupervisedEngine', () => {
  it('starts a crashed engine again on the same port, cleans up its processes and reports the exit', async () => {
    const harness = supervisor();
    const engine = await startSupervisedEngine(harness.deps);
    const first = harness.engines[0]!;
    harness.advance(30_000);

    const restarted = nextRestart(engine);
    first.crash('oom', 134);

    await expect(restarted).resolves.toEqual({ host: '127.0.0.1', port: first.port, deviceId: 'device-1' });
    expect(first.killTrackedProcesses).toHaveBeenCalledOnce();
    expect(harness.start).toHaveBeenLastCalledWith({ port: first.port, keptBrowserSessions: ['session-kept'] });
    expect(harness.reportExit).toHaveBeenCalledWith({ reason: 'oom', exit_code: 134, uptime_ms: 30_000, restart_count: 0, will_restart: true });
    expect(engine.port).toBe(first.port);
  });

  it('starts the first engine on the port the caller reserved and keeps that port after a crash', async () => {
    const harness = supervisor({ port: 61234 });
    const engine = await startSupervisedEngine(harness.deps);

    expect(harness.start).toHaveBeenCalledWith({ port: 61234, keptBrowserSessions: ['session-kept'] });
    expect(engine.port).toBe(61234);

    const restarted = nextRestart(engine);
    harness.engines[0]!.crash();

    await expect(restarted).resolves.toEqual({ host: '127.0.0.1', port: 61234, deviceId: 'device-1' });
  });

  it('starts on a new port when the old port is taken', async () => {
    const harness = supervisor();
    const engine = await startSupervisedEngine(harness.deps);
    const first = harness.engines[0]!;
    harness.start.mockRejectedValueOnce(new Error('listen EADDRINUSE'));

    const restarted = nextRestart(engine);
    first.crash();

    const address = await restarted;
    expect(address.port).not.toBe(first.port);
    expect(engine.port).toBe(address.port);
  });

  it('gives up and reports the exit as final when the engine cannot be started again', async () => {
    const harness = supervisor();
    const engine = await startSupervisedEngine(harness.deps);
    const failure = new Promise<Error>((resolve) => engine.onDidFail(resolve));
    harness.start.mockRejectedValueOnce(new Error('listen EADDRINUSE')).mockRejectedValueOnce(new Error('timed out after 60000 ms'));

    harness.engines[0]!.crash('oom', 134);

    await expect(failure).resolves.toMatchObject({ message: 'timed out after 60000 ms' });
    expect(harness.reportExit.mock.calls.map(([event]) => event)).toEqual([
      { reason: 'oom', exit_code: 134, uptime_ms: 0, restart_count: 0, will_restart: true },
      { reason: 'oom', exit_code: 134, uptime_ms: 0, restart_count: 0, will_restart: false },
    ]);
  });

  it(`gives up after ${ENGINE_MAX_RESTARTS} restarts in a row and reports why`, async () => {
    const harness = supervisor();
    const engine = await startSupervisedEngine(harness.deps);
    const failure = new Promise<Error>((resolve) => engine.onDidFail(resolve));

    for (let crash = 0; crash < ENGINE_MAX_RESTARTS; crash += 1) {
      const restarted = nextRestart(engine);
      harness.engines.at(-1)!.crash();
      await restarted;
    }
    harness.engines.at(-1)!.crash('crashed', 9);

    await expect(failure).resolves.toMatchObject({ message: `The Kimi Code engine stopped unexpectedly ${ENGINE_MAX_RESTARTS + 1} times in a row (last reason: crashed).` });
    expect(harness.start).toHaveBeenCalledTimes(ENGINE_MAX_RESTARTS + 1);
    expect(harness.reportExit).toHaveBeenLastCalledWith(expect.objectContaining({ exit_code: 9, restart_count: ENGINE_MAX_RESTARTS, will_restart: false }));
  });

  it('counts restarts from zero again after the engine has run for a while', async () => {
    const harness = supervisor();
    const engine = await startSupervisedEngine(harness.deps);

    for (let crash = 0; crash < ENGINE_MAX_RESTARTS; crash += 1) {
      const restarted = nextRestart(engine);
      harness.engines.at(-1)!.crash();
      await restarted;
    }
    harness.advance(ENGINE_STABLE_UPTIME_MS);
    const restarted = nextRestart(engine);
    harness.engines.at(-1)!.crash();

    await restarted;
    expect(harness.reportExit).toHaveBeenLastCalledWith(expect.objectContaining({ restart_count: 0, will_restart: true }));
  });

  it('holds main-process telemetry events while the engine restarts and sends them to the new engine', async () => {
    const harness = supervisor();
    const engine = await startSupervisedEngine(harness.deps);
    let send: ((event: string, properties?: Record<string, string | number>) => void) | undefined;
    await engine.wireTelemetry({ deviceId: 'device-1', firstLaunch: true, onTrackReady: (track) => { send = track; } });
    const first = harness.engines[0]!;
    send?.('window_lifecycle', { action: 'shown' });

    const restarted = nextRestart(engine);
    first.crash();
    send?.('global_shortcut_invoked', { action: 'summonApp' });
    await restarted;
    send?.('window_lifecycle', { action: 'hidden' });

    const second = harness.engines[1]!;
    expect(first.track.mock.calls).toEqual([['window_lifecycle', { action: 'shown' }]]);
    expect(second.wireTelemetry).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'device-1', firstLaunch: false }));
    expect(second.track.mock.calls).toEqual([
      ['global_shortcut_invoked', { action: 'summonApp' }],
      ['window_lifecycle', { action: 'hidden' }],
    ]);
  });

  it('reports the last sampled memory of the engine with its exit', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const harness = supervisor();
    const engine = await startSupervisedEngine(harness.deps);
    vi.advanceTimersByTime(60_000);

    const restarted = nextRestart(engine);
    harness.engines[0]!.crash();
    await restarted;

    expect(harness.reportExit).toHaveBeenCalledWith(expect.objectContaining({ working_set_bytes: 200 * 1024 * 1024 }));
  });

  it('leaves the engine stopped once the app closes it', async () => {
    const harness = supervisor();
    const engine = await startSupervisedEngine(harness.deps);
    const first = harness.engines[0]!;

    await engine.close();
    first.crash();
    await Promise.resolve();

    expect(first.close).toHaveBeenCalledOnce();
    expect(harness.start).toHaveBeenCalledOnce();
  });

  it('closes cleanly once the engine is given up', async () => {
    const harness = supervisor();
    const engine = await startSupervisedEngine(harness.deps);
    const telemetry = await engine.wireTelemetry({ deviceId: 'device-1', firstLaunch: true, onTrackReady: () => {} });
    const failure = new Promise<Error>((resolve) => engine.onDidFail(resolve));
    harness.start.mockRejectedValue(new Error('spawn failed'));
    const first = harness.engines[0]!;
    first.close.mockRejectedValue(new Error('The engine process is gone'));
    first.telemetryShutdown.mockRejectedValue(new Error('The engine process is gone'));

    first.crash();
    await failure;

    await expect(Promise.all([telemetry?.shutdown(), engine.close()])).resolves.toBeDefined();
  });

  it('closes only after the processes of a crashed engine are cleaned up', async () => {
    const harness = supervisor();
    const engine = await startSupervisedEngine(harness.deps);
    const first = harness.engines[0]!;
    let finishCleanup = (): void => {};
    first.killTrackedProcesses.mockReturnValue(new Promise<void>((resolve) => { finishCleanup = resolve; }));
    const restarted = nextRestart(engine);
    first.crash();
    await restarted;
    const order: string[] = [];

    const closed = engine.close().then(() => order.push('closed'));
    await expect.poll(() => harness.engines[1]!.close.mock.calls.length).toBe(1);
    order.push('cleaned up');
    finishCleanup();
    await closed;

    expect(order).toEqual(['cleaned up', 'closed']);
  });
});
