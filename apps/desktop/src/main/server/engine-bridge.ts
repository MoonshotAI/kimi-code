import { spawnSync } from 'node:child_process';

import type { IDisposable } from '@moonshot-ai/agent-core-v2';
import { Disposable } from '@moonshot-ai/agent-core-v2/_base/di/lifecycle';
import { Emitter, type Event } from '@moonshot-ai/agent-core-v2/_base/event';

import type { HostBrowserRunRequest, HostBrowserSubagentState } from '../../engine/browser/browser-host-contract';
import type { EngineHost } from '../../engine/engine-host';
import type { EngineLog } from '../../engine/host';
import type { BridgeBrowserRunRequest, EngineAddress, EngineApi, MainHostApi } from '../../engine/host-bridge';
import { createRpcEndpoint, type RpcEndpoint, type RpcPort } from '../../engine/rpc';
import type { ServerLogPayload } from '../../engine/server-log';
import type { DesktopBrowserHost } from '../browser/browser-host';

const TASKKILL_TIMEOUT_MS = 5_000;
const STOPPED_SUBAGENT: HostBrowserSubagentState = { running: false, eligible: false };
const NO_STATE_EVENTS: Event<void> = () => Disposable.None;

export function killProcessTreeSync(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true, timeout: TASKKILL_TIMEOUT_MS });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
}

export class TrackedProcessMirror {
  private pids: readonly number[] = [];
  private readonly changed = new Emitter<void>();
  readonly onDidChange: Event<void> = this.changed.event;

  constructor(private readonly kill: (pid: number) => void = killProcessTreeSync) {}

  update(pids: readonly number[]): void {
    this.pids = [...pids];
    this.changed.fire();
  }

  current(): readonly number[] {
    return this.pids;
  }

  killAllSync(): void {
    const pids = this.pids;
    this.pids = [];
    for (const pid of pids) {
      try {
        this.kill(pid);
      } catch {}
    }
    if (pids.length > 0) this.changed.fire();
  }
}

export interface MainBridgeDeps {
  readonly browser: DesktopBrowserHost;
  readonly log: EngineLog;
  readonly resolveProxy: (url: string) => Promise<string>;
  readonly onSessionDeleted: (sessionId: string) => void;
  readonly serverLog: (payload: ServerLogPayload) => void;
}

export interface MainBridge extends IDisposable {
  readonly engine: RpcEndpoint<EngineApi>;
  readonly processes: TrackedProcessMirror;
}

export function serveMainBridge(port: RpcPort, deps: MainBridgeDeps, processes = new TrackedProcessMirror()): MainBridge {
  const { browser } = deps;
  const subagents = new Map<string, { readonly sessionId: string; state: HostBrowserSubagentState }>();
  const subagentKey = (sessionId: string, agentId: string, generation: number): string => JSON.stringify([sessionId, agentId, generation]);
  const fromWire = (signal: AbortSignal, request: BridgeBrowserRunRequest): HostBrowserRunRequest => {
    const { subagent, ...rest } = request;
    if (subagent !== undefined && rest.run !== undefined) {
      const entry = subagents.get(subagentKey(rest.sessionId, rest.run.agentId, rest.run.generation));
      if (entry !== undefined) entry.state = subagent;
    }
    return { ...rest, signal };
  };
  const engine = createRpcEndpoint<MainHostApi, EngineApi>(port, {
    requests: {
      browserRun: (signal, request) => browser.run(fromWire(signal, request)),
      browserRefuseBeforeApproval: (signal, request) => browser.refuseBeforeApproval(fromWire(signal, request)),
      browserDialogReminder: (_signal, sessionId) => browser.dialogReminder(sessionId),
      resolveProxy: (_signal, url) => deps.resolveProxy(url),
    },
    notifications: {
      browserKeepSession: (sessionId) => browser.keepSession(sessionId),
      browserObserveMainTurn: (sessionId, turnId) => browser.observeMainTurn(sessionId, turnId),
      browserAttachSubagent: (sessionId, agentId, generation, state) => {
        const key = subagentKey(sessionId, agentId, generation);
        subagents.set(key, { sessionId, state });
        browser.attachSubagent(sessionId, {
          agentId,
          generation,
          onDidChangeState: NO_STATE_EVENTS,
          state: () => subagents.get(key)?.state ?? STOPPED_SUBAGENT,
        });
      },
      browserSubagentState: (sessionId, agentId, generation, state) => {
        const entry = subagents.get(subagentKey(sessionId, agentId, generation));
        if (entry !== undefined) entry.state = state;
      },
      browserDescribeSubagent: (sessionId, agentId, generation, description) => browser.describeSubagent(sessionId, agentId, generation, description),
      browserFinishSubagentTurn: (sessionId, run) => browser.finishSubagentTurn(sessionId, run),
      browserCloseSubagent: (sessionId, agentId, generation) => {
        subagents.delete(subagentKey(sessionId, agentId, generation));
        browser.closeSubagent(sessionId, agentId, generation);
      },
      browserCloseSession: (sessionId) => {
        for (const [key, entry] of subagents) if (entry.sessionId === sessionId) subagents.delete(key);
        browser.closeSession(sessionId);
      },
      sessionDeleted: (sessionId) => deps.onSessionDeleted(sessionId),
      log: (level, message) => deps.log[level](message),
      serverLog: (payload) => deps.serverLog(payload),
      trackedProcesses: (pids) => processes.update(pids),
    },
  });
  const availability = browser.onDidChangeAvailability(() => engine.notify('browserAvailability', browser.control.enabled()));
  engine.onDidClose(() => {
    availability.dispose();
    for (const [key, entry] of subagents) {
      const [, agentId, generation] = JSON.parse(key) as [string, string, number];
      browser.closeSubagent(entry.sessionId, agentId, generation);
    }
    subagents.clear();
  });
  return {
    engine,
    processes,
    dispose: () => engine.close(),
  };
}

export function createRemoteEngineHost(bridge: MainBridge, address: EngineAddress): EngineHost {
  const { engine, processes } = bridge;
  return {
    host: address.host,
    port: address.port,
    deviceId: address.deviceId,
    recoverHosts: () => engine.notify('recoverHosts'),
    imageMaxEdgePx: () => engine.request('imageMaxEdgePx', []),
    sessionCount: () => engine.request('sessionCount', []),
    wireTelemetry: async ({ deviceId, firstLaunch, onTrackReady }) => {
      if (!await engine.request('wireTelemetry', [{ deviceId, firstLaunch }])) return null;
      onTrackReady((event, properties) => engine.notify('track', event, properties));
      return { shutdown: () => engine.request('shutdownTelemetry', []) };
    },
    trackedProcessIds: () => processes.current(),
    onDidChangeTrackedProcesses: (listener) => processes.onDidChange(listener),
    killTrackedProcessesSync: () => processes.killAllSync(),
    close: () => engine.request('close', []),
  };
}
