import type { IDisposable } from '@moonshot-ai/agent-core-v2';
import { Disposable } from '@moonshot-ai/agent-core-v2/_base/di/lifecycle';
import { Emitter, type Event } from '@moonshot-ai/agent-core-v2/_base/event';
import { killRecordedProcessTree, killRecordedProcessTreeSync } from '@moonshot-ai/agent-core-v2/os/backends/node-local/processTree';
import type { ProcessTree } from '@moonshot-ai/agent-core-v2/os/interface/processTree';

import type { HostBrowserRunRequest, HostBrowserSubagentState } from '../../engine/browser/browser-host-contract';
import type { EngineHost } from '../../engine/engine-host';
import type { EngineLog } from '../../engine/host';
import type { BridgeBrowserRunRequest, EngineAddress, EngineApi, MainHostApi } from '../../engine/host-bridge';
import { createRpcEndpoint, type RpcEndpoint, type RpcPort } from '../../engine/rpc';
import type { ServerLogPayload } from '../../engine/server-log';
import type { DesktopBrowserHost } from '../browser/browser-host';
import { NodeReplBrowserBroker } from '../browser/node-repl-browser';
import { desktopNodeReplBrowserHost } from '../browser/node-repl-browser-host';

const STOPPED_SUBAGENT: HostBrowserSubagentState = { running: false, eligible: false };
const NO_STATE_EVENTS: Event<void> = () => Disposable.None;

function safelyPost(send: () => void): void {
  try { send(); } catch {}
}

export class TrackedProcessMirror {
  private processes: readonly ProcessTree[] = [];
  private readonly changed = new Emitter<void>();
  readonly onDidChange: Event<void> = this.changed.event;

  constructor(
    private readonly killSync: (tree: ProcessTree) => void = killRecordedProcessTreeSync,
    private readonly kill: (tree: ProcessTree) => Promise<void> = killRecordedProcessTree,
  ) {}

  update(processes: readonly ProcessTree[]): void {
    this.processes = [...processes];
    this.changed.fire();
  }

  current(): readonly ProcessTree[] {
    return this.processes;
  }

  killAllSync(): void {
    const processes = this.processes;
    this.processes = [];
    for (const tree of processes) {
      try {
        this.killSync(tree);
      } catch {}
    }
    if (processes.length > 0) this.changed.fire();
  }

  async killAll(): Promise<void> {
    await Promise.all(this.processes.map(async (tree) => {
      await this.kill(tree).catch(() => {});
      this.update(this.processes.filter((entry) => entry !== tree));
    }));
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
  const nodeReplBrokers = new Map<string, { readonly sessionId: string; readonly broker: NodeReplBrowserBroker }>();
  const closeNodeReplBrokers = (sessionId?: string): void => {
    for (const [channelId, entry] of nodeReplBrokers) {
      if (sessionId !== undefined && entry.sessionId !== sessionId) continue;
      nodeReplBrokers.delete(channelId);
      entry.broker.dispose();
    }
  };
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
        closeNodeReplBrokers(sessionId);
        browser.closeSession(sessionId);
      },
      nodeReplBrowserOpen: (sessionId, channelId) => {
        nodeReplBrokers.get(channelId)?.broker.dispose();
        const broker = new NodeReplBrowserBroker(desktopNodeReplBrowserHost(browser, sessionId), (message) => {
          safelyPost(() => engine.notify('nodeReplBrowserToRepl', channelId, message));
        });
        nodeReplBrokers.set(channelId, { sessionId, broker });
      },
      nodeReplBrowserFromRepl: (channelId, message) => {
        nodeReplBrokers.get(channelId)?.broker.handle(message);
      },
      nodeReplBrowserClose: (channelId) => {
        const entry = nodeReplBrokers.get(channelId);
        if (entry === undefined) return;
        nodeReplBrokers.delete(channelId);
        entry.broker.dispose();
      },
      sessionDeleted: (sessionId) => deps.onSessionDeleted(sessionId),
      log: (level, message) => deps.log[level](message),
      serverLog: (payload) => deps.serverLog(payload),
      trackedProcesses: (tracked) => processes.update(tracked),
    },
  }, (error) => deps.log.error('engine bridge handler failed', error));
  const availability = browser.onDidChangeAvailability(() => engine.notify('browserAvailability', browser.control.enabled()));
  engine.onDidClose(() => {
    availability.dispose();
    closeNodeReplBrokers();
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

export interface RemoteEngineHost extends EngineHost {
  killTrackedProcesses(): Promise<void>;
}

export function createRemoteEngineHost(bridge: MainBridge, address: EngineAddress): RemoteEngineHost {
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
    trackedProcesses: () => processes.current(),
    onDidChangeTrackedProcesses: (listener) => processes.onDidChange(listener),
    killTrackedProcessesSync: () => processes.killAllSync(),
    killTrackedProcesses: () => processes.killAll(),
    close: () => engine.request('close', []),
  };
}
