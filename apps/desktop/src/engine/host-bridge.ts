import type { IDisposable, TelemetryProperties } from '@moonshot-ai/agent-core-v2';
import { Emitter } from '@moonshot-ai/agent-core-v2/_base/event';
import type { ProcessTree } from '@moonshot-ai/agent-core-v2/os/interface/processTree';

import type { NodeReplBrowserChannel, NodeReplBrowserChannelFactory } from '../shared/node-repl-browser';

import type {
  HostBrowserRun,
  HostBrowserRunRequest,
  HostBrowserRunResult,
  HostBrowserSubagent,
  HostBrowserSubagentState,
  IHostBrowser,
} from './browser/browser-host-contract';
import { DESKTOP_BROWSER_MESSAGES, DESKTOP_BROWSER_TOOL } from './browser/browser-tool-definition';
import type { EngineHost } from './engine-host';
import type { EngineHostInfo, EngineLog } from './host';
import { monitorEventLoop, type EventLoopDelay, type EventLoopDelayMonitor } from './event-loop';
import { createRpcEndpoint, type RpcEndpoint, type RpcPort, type RpcSide } from './rpc';
import type { ServerLogPayload } from './server-log';
import type { EngineTelemetry } from './telemetry';

export type EngineLogLevel = 'info' | 'warn' | 'error';

export interface BridgeBrowserRunRequest extends Omit<HostBrowserRunRequest, 'signal'> {
  readonly subagent?: HostBrowserSubagentState;
}

export interface MainHostApi extends RpcSide {
  readonly requests: {
    browserRun(request: BridgeBrowserRunRequest): Promise<HostBrowserRunResult>;
    browserRefuseBeforeApproval(request: BridgeBrowserRunRequest): Promise<HostBrowserRunResult | undefined>;
    browserDialogReminder(sessionId: string): Promise<string | undefined>;
    resolveProxy(url: string): Promise<string>;
  };
  readonly notifications: {
    browserKeepSession(sessionId: string): void;
    browserObserveMainTurn(sessionId: string, turnId: number): void;
    browserAttachSubagent(sessionId: string, agentId: string, generation: number, state: HostBrowserSubagentState): void;
    browserSubagentState(sessionId: string, agentId: string, generation: number, state: HostBrowserSubagentState): void;
    browserDescribeSubagent(sessionId: string, agentId: string, generation: number, description: string | undefined): void;
    browserFinishSubagentTurn(sessionId: string, run: HostBrowserRun): void;
    browserCloseSubagent(sessionId: string, agentId: string, generation: number): void;
    browserCloseSession(sessionId: string): void;
    nodeReplBrowserOpen(sessionId: string, channelId: string): void;
    nodeReplBrowserFromRepl(channelId: string, message: Record<string, unknown>): void;
    nodeReplBrowserClose(channelId: string): void;
    sessionDeleted(sessionId: string): void;
    log(level: EngineLogLevel, message: string): void;
    serverLog(payload: ServerLogPayload): void;
    trackedProcesses(processes: readonly ProcessTree[]): void;
  };
}

export interface EngineTelemetryRequest {
  readonly deviceId: string;
  readonly firstLaunch: boolean;
}

export interface EngineStartRequest {
  readonly info: EngineHostInfo;
  readonly authSecret: string;
  readonly webAssetsDir?: string;
  readonly corsOrigins: readonly string[];
  readonly browserControlEnabled: boolean;
  readonly keptBrowserSessions: readonly string[];
  readonly port: number;
  readonly parentPid: number;
  readonly preloads: readonly string[];
}

export interface EngineAddress {
  readonly host: string;
  readonly port: number;
  readonly deviceId: string;
}

export interface EngineApi extends RpcSide {
  readonly requests: {
    start(request: EngineStartRequest): Promise<EngineAddress>;
    eventLoopDelay(): Promise<EventLoopDelay | undefined>;
    sessionCount(): Promise<number>;
    imageMaxEdgePx(): Promise<number>;
    wireTelemetry(request: EngineTelemetryRequest): Promise<boolean>;
    shutdownTelemetry(): Promise<void>;
    close(): Promise<void>;
  };
  readonly notifications: {
    browserAvailability(controlEnabled: boolean): void;
    nodeReplBrowserToRepl(channelId: string, message: Record<string, unknown>): void;
    track(event: string, properties: TelemetryProperties | undefined): void;
    recoverHosts(): void;
  };
}

export interface RemoteHostBrowser extends IHostBrowser, IDisposable {
  setControlEnabled(enabled: boolean): void;
  restoreKeptSessions(sessionIds: readonly string[]): void;
}

function subagentKey(sessionId: string, agentId: string): string {
  return JSON.stringify([sessionId, agentId]);
}

export function createRemoteHostBrowser(main: RpcEndpoint<MainHostApi>, controlEnabled: boolean): RemoteHostBrowser {
  const kept = new Set<string>();
  const agents = new Map<string, { readonly sessionId: string; readonly agent: HostBrowserSubagent; readonly subscription: IDisposable }>();
  const availability = new Emitter<void>();
  let enabled = controlEnabled;

  const forgetAgent = (key: string): void => {
    agents.get(key)?.subscription.dispose();
    agents.delete(key);
  };
  const toWire = (request: HostBrowserRunRequest): BridgeBrowserRunRequest => {
    const { signal: _signal, ...rest } = request;
    const run = request.run;
    const attached = run === undefined ? undefined : agents.get(subagentKey(request.sessionId, run.agentId));
    if (attached === undefined || attached.agent.generation !== run?.generation) return rest;
    return { ...rest, subagent: attached.agent.state() };
  };

  return {
    _serviceBrand: undefined,
    tool: DESKTOP_BROWSER_TOOL,
    messages: DESKTOP_BROWSER_MESSAGES,
    onDidChangeAvailability: availability.event,
    setControlEnabled: (next) => {
      enabled = next;
      if (next) kept.clear();
      availability.fire();
    },
    restoreKeptSessions: (sessionIds) => {
      for (const sessionId of sessionIds) kept.add(sessionId);
    },
    allows: (sessionId) => enabled || kept.has(sessionId),
    keepSession: (sessionId) => {
      kept.add(sessionId);
      main.notify('browserKeepSession', sessionId);
    },
    observeMainTurn: (sessionId, turnId) => {
      main.notify('browserObserveMainTurn', sessionId, turnId);
    },
    run: (request) => main.request('browserRun', [toWire(request)], request.signal),
    refuseBeforeApproval: (request) => main.request('browserRefuseBeforeApproval', [toWire(request)], request.signal),
    attachSubagent: (sessionId, agent) => {
      const key = subagentKey(sessionId, agent.agentId);
      forgetAgent(key);
      const subscription = agent.onDidChangeState(() => {
        main.notify('browserSubagentState', sessionId, agent.agentId, agent.generation, agent.state());
      });
      agents.set(key, { sessionId, agent, subscription });
      main.notify('browserAttachSubagent', sessionId, agent.agentId, agent.generation, agent.state());
    },
    describeSubagent: (sessionId, agentId, generation, description) => {
      main.notify('browserDescribeSubagent', sessionId, agentId, generation, description);
    },
    finishSubagentTurn: (sessionId, run) => {
      main.notify('browserFinishSubagentTurn', sessionId, run);
    },
    closeSubagent: (sessionId, agentId, generation) => {
      const key = subagentKey(sessionId, agentId);
      if (agents.get(key)?.agent.generation === generation) forgetAgent(key);
      main.notify('browserCloseSubagent', sessionId, agentId, generation);
    },
    closeSession: (sessionId) => {
      for (const [key, entry] of agents) if (entry.sessionId === sessionId) forgetAgent(key);
      kept.delete(sessionId);
      main.notify('browserCloseSession', sessionId);
    },
    dialogReminder: (sessionId) => main.request('browserDialogReminder', [sessionId]),
    dispose: () => {
      for (const key of agents.keys()) forgetAgent(key);
      availability.dispose();
      kept.clear();
    },
  };
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  return typeof error === 'string' ? error : JSON.stringify(error);
}

export function bridgeEngineLog(main: RpcEndpoint<MainHostApi>): EngineLog {
  return {
    info: (message) => main.notify('log', 'info', message),
    warn: (message) => main.notify('log', 'warn', message),
    error: (message, error) => main.notify('log', 'error', error === undefined ? message : `${message}  ${describeError(error)}`),
  };
}

export interface EngineBridge {
  readonly main: RpcEndpoint<MainHostApi>;
  readonly browser: RemoteHostBrowser;
  readonly nodeReplBrowser: NodeReplBrowserChannelFactory;
}

function safelyNotify(send: () => void): void {
  try { send(); } catch {}
}

export type EngineStarter = (request: EngineStartRequest, bridge: EngineBridge) => Promise<EngineHost>;

export function serveEngineBridge(port: RpcPort, start: EngineStarter): EngineBridge {
  let engine: EngineHost | undefined;
  let starting: Promise<EngineAddress> | undefined;
  let eventLoop: EventLoopDelayMonitor | undefined;
  let telemetry: EngineTelemetry | null = null;
  let track: ((event: string, properties: TelemetryProperties | undefined) => void) | undefined;
  const nodeReplPosts = new Map<string, (message: Record<string, unknown>) => void>();
  let nextNodeReplChannelId = 0;
  const ready = (): EngineHost => {
    if (engine === undefined) throw new Error('The engine is still starting');
    return engine;
  };
  const main = createRpcEndpoint<EngineApi, MainHostApi>(port, {
    requests: {
      start: (_signal, request) => (starting ??= (async () => {
        browser.setControlEnabled(request.browserControlEnabled);
        browser.restoreKeptSessions(request.keptBrowserSessions);
        eventLoop = monitorEventLoop();
        const started = await start(request, bridge);
        engine = started;
        main.notify('trackedProcesses', started.trackedProcesses());
        started.onDidChangeTrackedProcesses(() => main.notify('trackedProcesses', started.trackedProcesses()));
        return { host: started.host, port: started.port, deviceId: started.deviceId };
      })()),
      eventLoopDelay: () => eventLoop?.take(),
      sessionCount: () => ready().sessionCount(),
      imageMaxEdgePx: () => ready().imageMaxEdgePx(),
      wireTelemetry: async (_signal, request) => {
        telemetry = await ready().wireTelemetry({
          ...request,
          onTrackReady: (next) => {
            track = next;
          },
        });
        return telemetry !== null;
      },
      shutdownTelemetry: async () => {
        await telemetry?.shutdown();
      },
      close: async () => {
        const current = ready();
        try {
          await current.close();
        } finally {
          current.killTrackedProcessesSync();
        }
      },
    },
    notifications: {
      browserAvailability: (enabled) => browser.setControlEnabled(enabled),
      nodeReplBrowserToRepl: (channelId, message) => { nodeReplPosts.get(channelId)?.(message); },
      track: (event, properties) => track?.(event, properties),
      recoverHosts: () => engine?.recoverHosts(),
    },
  }, (error) => bridgeEngineLog(main).error('engine bridge handler failed', error));
  const browser = createRemoteHostBrowser(main, false);
  main.onDidClose(() => { nodeReplPosts.clear(); });
  const nodeReplBrowser: NodeReplBrowserChannelFactory = (sessionId, post) => {
    const channelId = `repl-${++nextNodeReplChannelId}`;
    nodeReplPosts.set(channelId, post);
    safelyNotify(() => main.notify('nodeReplBrowserOpen', sessionId, channelId));
    let disposed = false;
    return {
      handle: (message) => {
        if (!disposed) safelyNotify(() => main.notify('nodeReplBrowserFromRepl', channelId, message));
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        nodeReplPosts.delete(channelId);
        safelyNotify(() => main.notify('nodeReplBrowserClose', channelId));
      },
    };
  };
  const bridge: EngineBridge = { main, browser, nodeReplBrowser };
  return bridge;
}
