import { getClientApi } from '../../client/api';
import { reactive } from 'vue';
import type {
  AppMcpAuthState,
  AppMcpAuthStatus,
  AppMcpServerLocator,
  AppPluginCapabilities,
} from '../../../core/api';
import {
  classifyMcpAuthError,
  isMcpAuthCancelledError,
  type McpAuthErrorKind,
} from './mcpAuthPresentation';

export type McpAuthorizationTarget =
  | {
      source?: 'plugin';
      pluginId: string;
      serverName: string;
      runtimeName: string;
    }
  | {
      source: 'global';
      name: string;
      runtimeName: string;
      cwd?: string;
    };

export type McpAuthorizationPhase = 'idle' | 'starting' | 'waiting' | 'cancelling' | 'resetting';

export interface McpAuthorizationViewState {
  status?: AppMcpAuthState;
  phase: McpAuthorizationPhase;
  flowId?: string;
  authorizationUrl?: string;
  error?: string;
  errorKind?: McpAuthErrorKind;
  discoveryError?: string;
  openBlocked?: boolean;
  cancelled?: boolean;
}

type CompletionOutcome = { ok: true } | { ok: false; error: unknown };

interface ActiveFlow {
  flowId: string;
  authorizationUrl: string;
  controller: AbortController;
  targets: Map<string, McpAuthorizationTarget>;
  cancelling?: boolean;
  outcome?: CompletionOutcome;
}

const AUTHORIZATION_TIMEOUT_MS = 900_000;
const states = reactive<Record<string, McpAuthorizationViewState>>({});
const operations = new Map<string, Promise<void>>();
const activeFlows = new Map<string, ActiveFlow>();
const controllers = new Map<string, AbortController>();
const openedFlowIds = new Set<string>();
const openedRuntimeFlowIds = new Map<string, string>();
const scopeGenerations = new Map<string, number>();
const statusTickets = new Map<string, number>();
let refreshTicket = 0;

function beginRefresh(scope: string): { generation: number; ticket: number } {
  const generation = (scopeGenerations.get(scope) ?? 0) + 1;
  scopeGenerations.set(scope, generation);
  refreshTicket += 1;
  return { generation, ticket: refreshTicket };
}

function isCurrentScope(scope: string, generation: number): boolean {
  return scopeGenerations.get(scope) === generation;
}

function flowForRuntime(runtimeName: string): ActiveFlow | undefined {
  for (const flow of activeFlows.values()) {
    if (flow.targets.has(runtimeName)) return flow;
  }
  return undefined;
}

function markFlowOpened(runtimeName: string, flowId: string): void {
  openedFlowIds.add(flowId);
  openedRuntimeFlowIds.set(runtimeName, flowId);
}

function clearOpenedFlow(runtimeName: string, flowId: string): void {
  openedFlowIds.delete(flowId);
  if (openedRuntimeFlowIds.get(runtimeName) === flowId) {
    openedRuntimeFlowIds.delete(runtimeName);
  }
}

function clearOpenedRuntime(runtimeName: string): void {
  const flowId = openedRuntimeFlowIds.get(runtimeName);
  if (flowId === undefined) return;
  clearOpenedFlow(runtimeName, flowId);
}

export function customMcpAuthStateKey(server: { name: string; scope?: 'global' | 'project'; projectDir?: string }): string {
  return server.scope === 'project' ? `project:${server.projectDir ?? ''}:${server.name}` : `global:${server.name}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function locatorOf(target: McpAuthorizationTarget): AppMcpServerLocator {
  if (target.source === 'global') return { source: 'global', name: target.name };
  return { source: 'plugin', pluginId: target.pluginId, serverName: target.serverName };
}

function beginTargetAuth(target: McpAuthorizationTarget) {
  const api = getClientApi();
  const locator = locatorOf(target);
  return target.source === 'global' && target.cwd !== undefined
    ? api.beginMcpAuth(locator, { cwd: target.cwd })
    : api.beginMcpAuth(locator);
}

function resetTargetAuth(target: McpAuthorizationTarget) {
  const api = getClientApi();
  const locator = locatorOf(target);
  return target.source === 'global' && target.cwd !== undefined
    ? api.resetMcpAuth(locator, { cwd: target.cwd })
    : api.resetMcpAuth(locator);
}

function mergeAuthStatus(
  inspected: AppMcpAuthState | undefined,
  offline: AppMcpAuthState | undefined,
): AppMcpAuthState {
  if (inspected === 'not-applicable' && offline === 'oauth-required') return offline;
  if (inspected === undefined || inspected === 'unavailable') return offline ?? 'unavailable';
  return inspected;
}

function applyAuthStatuses(
  statuses: readonly AppMcpAuthStatus[],
  ticket: number,
  clearDiscoveryErrors: boolean,
): void {
  if (clearDiscoveryErrors) {
    for (const key of Object.keys(states)) states[key]!.discoveryError = undefined;
  }
  for (const item of statuses) {
    if ((statusTickets.get(item.name) ?? 0) >= ticket) continue;
    statusTickets.set(item.name, ticket);
    const previous = states[item.name];
    const next: McpAuthorizationViewState = {
      ...previous,
      status: item.authStatus,
      phase: previous?.phase ?? 'idle',
    };
    if (item.authStatus === 'oauth-authorized') next.cancelled = undefined;
    states[item.name] = next;
  }
}

interface PluginAuthorizationSnapshot {
  capabilities: AppPluginCapabilities;
  statuses: AppMcpAuthStatus[];
}

async function inspectPluginAuthorization(pluginId: string): Promise<PluginAuthorizationSnapshot> {
  const [capabilities, offlineStatuses] = await Promise.all([
    getClientApi().getPluginInfo(pluginId),
    getClientApi().getMcpAuthStatuses(),
  ]);
  const remoteServers = capabilities.mcpServers.filter(
    (item) => item.enabled && item.transport !== 'stdio',
  );
  if (remoteServers.length === 0) return { capabilities, statuses: offlineStatuses };
  const inspections = await getClientApi().inspectMcpAuthStatuses(
    remoteServers.map((item) => ({
      source: 'plugin',
      pluginId,
      serverName: item.name,
    })),
  );
  const inspectedByName = new Map(
    inspections.map((item) => [item.name, item.authStatus]),
  );
  const offlineByName = new Map(
    offlineStatuses.map((item) => [item.name, item.authStatus]),
  );
  const statuses = capabilities.mcpServers.map((item) => ({
    name: item.runtimeName,
    authStatus: mergeAuthStatus(inspectedByName.get(item.runtimeName), offlineByName.get(item.runtimeName)),
  }));
  return { capabilities, statuses };
}

async function refresh(pluginId?: string): Promise<void> {
  const scope = pluginId === undefined ? 'all' : `plugin:${pluginId}`;
  const { generation, ticket } = beginRefresh(scope);
  try {
    const statuses = pluginId === undefined
      ? await getClientApi().getMcpAuthStatuses()
      : (await inspectPluginAuthorization(pluginId)).statuses;
    applyAuthStatuses(statuses, ticket, isCurrentScope(scope, generation));
  } catch (error) {
    if (isCurrentScope(scope, generation)) throw error;
  }
}

interface ServerAuthTarget {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  enabled: boolean;
  stateKey?: string;
  locator?: AppMcpServerLocator;
  cwd?: string;
}

async function refreshServers(targets: readonly ServerAuthTarget[]): Promise<void> {
  if (targets.length === 0) return;
  const { generation, ticket } = beginRefresh('servers');
  const api = getClientApi();
  const byCwd = new Map<string | undefined, ServerAuthTarget[]>();
  for (const target of targets) {
    const group = byCwd.get(target.cwd) ?? [];
    group.push(target);
    byCwd.set(target.cwd, group);
  }
  const merged: AppMcpAuthStatus[] = [];
  await Promise.all(
    [...byCwd.entries()].map(async ([cwd, group]) => {
      const options = cwd === undefined ? undefined : { cwd };
      const [offlineResult, inspectedResult] = await Promise.allSettled([
        api.getMcpAuthStatuses(options),
        (async () => {
          const remote = group.filter((item) => item.enabled && item.transport !== 'stdio');
          if (remote.length === 0) return [];
          return api.inspectMcpAuthStatuses(remote.map((item) => item.locator ?? { source: 'global', name: item.name }), options);
        })(),
      ]);
      const offlineByName = new Map(
        (offlineResult.status === 'fulfilled' ? offlineResult.value : []).map((item) => [item.name, item.authStatus]),
      );
      const inspectedByName = new Map(
        (inspectedResult.status === 'fulfilled' ? inspectedResult.value : []).map((item) => [item.name, item.authStatus]),
      );
      for (const target of group) {
        merged.push({
          name: target.stateKey ?? target.name,
          authStatus: mergeAuthStatus(inspectedByName.get(target.name), offlineByName.get(target.name)),
        });
      }
    }),
  );
  applyAuthStatuses(merged, ticket, isCurrentScope('servers', generation));
}

type AuthorizationPopup = Window | null | undefined;

function prepareAuthorizationPopup(): AuthorizationPopup {
  const desktop = (window as {
    kimiDesktop?: { openExternal?: (url: string) => Promise<void> };
  }).kimiDesktop;
  if (desktop?.openExternal !== undefined) return undefined;
  try {
    const popup = window.open('about:blank', '_blank');
    if (popup !== null) popup.opener = null;
    return popup;
  } catch {
    return null;
  }
}

async function openFlow(
  target: McpAuthorizationTarget,
  flow: ActiveFlow,
  popup: AuthorizationPopup,
): Promise<void> {
  if (openedFlowIds.has(flow.flowId)) return;
  markFlowOpened(target.runtimeName, flow.flowId);
  let blocked = false;
  try {
    const desktop = (window as {
      kimiDesktop?: { openExternal?: (url: string) => Promise<void> };
    }).kimiDesktop;
    if (desktop?.openExternal !== undefined) {
      popup?.close();
      await desktop.openExternal(flow.authorizationUrl);
    } else if (popup === null) {
      blocked = true;
    } else if (popup !== undefined) {
      if (popup.closed) {
        blocked = true;
      } else {
        popup.location.href = flow.authorizationUrl;
        popup.opener = null;
      }
    } else {
      const opened = window.open(flow.authorizationUrl, '_blank');
      blocked = opened === null;
      if (opened !== null) opened.opener = null;
    }
  } catch {
    blocked = true;
  }
  if (blocked && activeFlows.get(flow.flowId) === flow) {
    states[target.runtimeName] = {
      ...states[target.runtimeName],
      phase: 'waiting',
      openBlocked: true,
    };
  }
}

async function applyCompletion(flow: ActiveFlow, outcome: CompletionOutcome): Promise<void> {
  if (activeFlows.get(flow.flowId) !== flow) return;
  activeFlows.delete(flow.flowId);
  if (!outcome.ok) {
    const cancelled = isMcpAuthCancelledError(outcome.error);
    for (const runtimeName of flow.targets.keys()) {
      controllers.delete(runtimeName);
      clearOpenedFlow(runtimeName, flow.flowId);
      states[runtimeName] = {
        ...states[runtimeName],
        phase: 'idle',
        flowId: undefined,
        authorizationUrl: undefined,
        error: cancelled ? undefined : errorMessage(outcome.error),
        errorKind: cancelled ? undefined : classifyMcpAuthError(outcome.error),
        openBlocked: undefined,
        cancelled: cancelled ? true : undefined,
      };
    }
    return;
  }
  for (const [runtimeName, target] of flow.targets) {
    controllers.delete(runtimeName);
    states[runtimeName] = {
      ...states[runtimeName],
      status: 'oauth-authorized',
      phase: 'idle',
      flowId: undefined,
      authorizationUrl: undefined,
      error: undefined,
      errorKind: undefined,
      openBlocked: undefined,
      cancelled: undefined,
    };
    if (target.source !== 'global') {
      const pluginState = states[target.pluginId];
      if (pluginState !== undefined) pluginState.discoveryError = undefined;
    }
  }
  await refresh().catch(() => undefined);
}

async function watchCompletion(flow: ActiveFlow, completion: Promise<null>): Promise<void> {
  let outcome: CompletionOutcome;
  try {
    await completion;
    outcome = { ok: true };
  } catch (error) {
    outcome = { ok: false, error };
  }
  flow.outcome = outcome;
  if (flow.cancelling === true) return;
  await applyCompletion(flow, outcome);
}

async function performAuthorization(
  target: McpAuthorizationTarget,
  controller: AbortController,
  popup: AuthorizationPopup,
): Promise<void> {
  let flow: ActiveFlow | undefined;
  try {
    states[target.runtimeName] = {
      ...states[target.runtimeName],
      phase: 'starting',
      error: undefined,
      errorKind: undefined,
      openBlocked: undefined,
      cancelled: undefined,
    };
    const result = await beginTargetAuth(target);
    if (controller.signal.aborted) {
      popup?.close();
      if (result.status === 'authorization-required') {
        await getClientApi().cancelMcpAuth(result.flowId).catch(() => undefined);
      }
      return;
    }
    if (result.status === 'already-authorized') {
      popup?.close();
      controllers.delete(target.runtimeName);
      states[target.runtimeName] = {
        ...states[target.runtimeName],
        status: 'oauth-authorized',
        phase: 'idle',
        error: undefined,
        errorKind: undefined,
        openBlocked: undefined,
        cancelled: undefined,
      };
      return;
    }
    const shared = activeFlows.get(result.flowId);
    if (shared !== undefined) {
      controllers.delete(target.runtimeName);
      shared.targets.set(target.runtimeName, target);
      states[target.runtimeName] = {
        ...states[target.runtimeName],
        status: 'oauth-required',
        phase: 'waiting',
        flowId: shared.flowId,
        authorizationUrl: shared.authorizationUrl,
      };
      popup?.close();
      return;
    }
    flow = {
      flowId: result.flowId,
      authorizationUrl: result.authorizationUrl,
      controller,
      targets: new Map([[target.runtimeName, target]]),
    };
    activeFlows.set(flow.flowId, flow);
    states[target.runtimeName] = {
      ...states[target.runtimeName],
      status: 'oauth-required',
      phase: 'waiting',
      flowId: flow.flowId,
      authorizationUrl: flow.authorizationUrl,
    };
    const completion = getClientApi().completeMcpAuth({
      flowId: flow.flowId,
      timeoutMs: AUTHORIZATION_TIMEOUT_MS,
      signal: controller.signal,
    });
    void watchCompletion(flow, completion);
    await openFlow(target, flow, popup);
  } catch (error) {
    popup?.close();
    if (flow !== undefined) {
      activeFlows.delete(flow.flowId);
      clearOpenedFlow(target.runtimeName, flow.flowId);
    }
    controllers.delete(target.runtimeName);
    if (controller.signal.aborted) return;
    const cancelled = isMcpAuthCancelledError(error);
    states[target.runtimeName] = {
      ...states[target.runtimeName],
      phase: 'idle',
      flowId: undefined,
      authorizationUrl: undefined,
      error: cancelled ? undefined : errorMessage(error),
      errorKind: cancelled ? undefined : classifyMcpAuthError(error),
      openBlocked: undefined,
      cancelled: cancelled ? true : undefined,
    };
  }
}

export function useMcpAuthorization() {
  async function authorize(
    target: McpAuthorizationTarget,
    popup?: AuthorizationPopup,
  ): Promise<void> {
    if (flowForRuntime(target.runtimeName) !== undefined) {
      popup?.close();
      return;
    }
    const existing = operations.get(target.runtimeName);
    if (existing !== undefined) {
      popup?.close();
      return existing;
    }
    const preparedPopup = popup === undefined ? prepareAuthorizationPopup() : popup;
    const controller = new AbortController();
    controllers.set(target.runtimeName, controller);
    const operation = performAuthorization(target, controller, preparedPopup);
    operations.set(target.runtimeName, operation);
    try {
      await operation;
    } finally {
      if (operations.get(target.runtimeName) === operation) operations.delete(target.runtimeName);
    }
  }

  async function cancel(runtimeName: string): Promise<void> {
    const flow = flowForRuntime(runtimeName);
    if (flow === undefined) {
      const controller = controllers.get(runtimeName);
      if (controller === undefined || states[runtimeName]?.phase !== 'starting') return;
      controller.abort();
      controllers.delete(runtimeName);
      states[runtimeName] = {
        ...states[runtimeName],
        phase: 'idle',
        flowId: undefined,
        authorizationUrl: undefined,
        error: undefined,
        errorKind: undefined,
        openBlocked: undefined,
        cancelled: true,
      };
      return;
    }
    states[runtimeName] = {
      ...states[runtimeName],
      phase: 'cancelling',
      error: undefined,
      errorKind: undefined,
      cancelled: undefined,
    };
    if (flow.targets.size > 1) {
      flow.targets.delete(runtimeName);
      controllers.delete(runtimeName);
      clearOpenedRuntime(runtimeName);
      states[runtimeName] = {
        ...states[runtimeName],
        phase: 'idle',
        flowId: undefined,
        authorizationUrl: undefined,
        error: undefined,
        errorKind: undefined,
        openBlocked: undefined,
        cancelled: true,
      };
      return;
    }
    flow.cancelling = true;
    try {
      await getClientApi().cancelMcpAuth(flow.flowId);
    } catch (error) {
      flow.cancelling = false;
      if (flow.outcome !== undefined) {
        await applyCompletion(flow, flow.outcome);
        return;
      }
      if (activeFlows.get(flow.flowId) === flow) {
        states[runtimeName] = {
          ...states[runtimeName],
          phase: 'waiting',
          flowId: flow.flowId,
          authorizationUrl: flow.authorizationUrl,
          error: errorMessage(error),
          errorKind: undefined,
        };
      }
      return;
    }
    const currentFlow = flowForRuntime(runtimeName);
    if (currentFlow !== undefined && currentFlow !== flow) return;
    activeFlows.delete(flow.flowId);
    controllers.delete(runtimeName);
    clearOpenedFlow(runtimeName, flow.flowId);
    flow.controller.abort();
    states[runtimeName] = {
      ...states[runtimeName],
      phase: 'idle',
      flowId: undefined,
      authorizationUrl: undefined,
      error: undefined,
      errorKind: undefined,
      openBlocked: undefined,
      cancelled: true,
    };
  }

  async function reset(target: McpAuthorizationTarget): Promise<void> {
    const existing = operations.get(target.runtimeName);
    if (existing !== undefined) return existing;
    const operation = (async () => {
      states[target.runtimeName] = {
        ...states[target.runtimeName],
        phase: 'resetting',
        error: undefined,
        errorKind: undefined,
        cancelled: undefined,
      };
      try {
        await resetTargetAuth(target);
        clearOpenedRuntime(target.runtimeName);
        states[target.runtimeName] = {
          ...states[target.runtimeName],
          status: 'oauth-required',
          phase: 'idle',
          flowId: undefined,
          authorizationUrl: undefined,
          error: undefined,
          errorKind: undefined,
          openBlocked: undefined,
          cancelled: true,
        };
        if (target.source === 'global') {
          await refreshServers([{ name: target.name, stateKey: target.runtimeName, transport: 'http', enabled: true, ...(target.cwd === undefined ? {} : { cwd: target.cwd }) }]).catch(() => undefined);
        } else {
          await refresh(target.pluginId).catch(() => undefined);
        }
      } catch (error) {
        states[target.runtimeName] = {
          ...states[target.runtimeName],
          phase: 'idle',
          error: errorMessage(error),
          errorKind: undefined,
        };
      }
    })();
    operations.set(target.runtimeName, operation);
    try {
      await operation;
    } finally {
      if (operations.get(target.runtimeName) === operation) operations.delete(target.runtimeName);
    }
  }

  async function authorizePlugin(pluginId: string): Promise<void> {
    states[pluginId] = { ...states[pluginId], phase: 'idle', discoveryError: undefined };
    try {
      const { capabilities, statuses } = await inspectPluginAuthorization(pluginId);
      const required = new Set(
        statuses
          .filter((item) => item.authStatus === 'oauth-required' || item.authStatus === 'oauth-expired')
          .map((item) => item.name),
      );
      const server = capabilities.mcpServers.find((item) => required.has(item.runtimeName));
      if (server === undefined) return;
      await authorize({ pluginId, serverName: server.name, runtimeName: server.runtimeName });
    } catch (error) {
      states[pluginId] = {
        ...states[pluginId],
        phase: 'idle',
        discoveryError: errorMessage(error),
      };
    }
  }

  return {
    states: states as Readonly<Record<string, McpAuthorizationViewState>>,
    refresh,
    refreshServers,
    authorize,
    authorizePlugin,
    cancel,
    reset,
  };
}

export function __resetMcpAuthorizationForTests(): void {
  scopeGenerations.clear();
  statusTickets.clear();
  for (const controller of controllers.values()) controller.abort();
  operations.clear();
  activeFlows.clear();
  controllers.clear();
  openedFlowIds.clear();
  openedRuntimeFlowIds.clear();
  for (const key of Object.keys(states)) delete states[key];
}
