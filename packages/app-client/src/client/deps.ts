import { destroyPanelContext, destroyPanelWorkspace } from '../panel/panelPersistence';
import { resetObservationScopes, sessionReadScope, workspaceReadScope } from './observationScope';

import type { HostRoutingControls, KimiWebApi } from '@moonshot-ai/app-core/api';
import type { Translator } from '@moonshot-ai/app-core/contracts';

export interface KimiClientDeps {
  api: () => KimiWebApi;
  t: Translator;
  onSessionDestroyed?: (sessionId: string) => void;
  onSessionDeleted?: (sessionId: string) => void;
  onSessionForked?: (sourceSessionId: string, targetSessionId: string) => Promise<void> | void;
  onWorkspaceDestroyed?: (workspaceId: string, root: string, sessionIds: string[]) => void;
}

const defaultDeps: KimiClientDeps = {
  api: () => {
    throw new Error('[@moonshot-ai/app-client] client deps not installed — call setKimiClientDeps() at app bootstrap');
  },
  t: (key) => key,
};

const cell = ((globalThis as { __kimiAppClientDeps?: { current: KimiClientDeps } }).__kimiAppClientDeps ??= {
  current: defaultDeps,
});

export function setKimiClientDeps(deps: KimiClientDeps): void {
  resetObservationScopes();
  cell.current = deps;
}

export function resetKimiClientDeps(): void {
  resetObservationScopes();
  cell.current = defaultDeps;
}

const lazyApi = new Proxy<KimiWebApi>({} as KimiWebApi, {
  get(_target, prop) {
    const api = cell.current.api() as unknown as Record<PropertyKey, unknown>;
    return api[prop];
  },
});

export function getKimiWebApi(): KimiWebApi {
  return lazyApi;
}

function hostRouting(): Partial<HostRoutingControls> {
  if (cell.current === defaultDeps || cell.current.api === defaultDeps.api) return {};
  return (cell.current.api() as Partial<HostRoutingControls> | undefined) ?? {};
}

export function getDeviceApi(hostId: string | undefined): KimiWebApi {
  const deviceApi = hostRouting().deviceApi;
  if (deviceApi !== undefined) return deviceApi(hostId);
  if (hostId === undefined) return getKimiWebApi();
  throw new Error(`SSH host "${hostId}" is unavailable without host routing`);
}

export function t(key: string, params?: Record<string, unknown>): string {
  return cell.current.t(key, params);
}

export function notifySessionDestroyed(sessionId: string): void {
  sessionReadScope.forget(sessionId);
  destroyPanelContext(sessionId);
  cell.current.onSessionDestroyed?.(sessionId);
}

export function notifySessionDeleted(sessionId: string): void {
  cell.current.onSessionDeleted?.(sessionId);
}

export async function notifySessionForked(sourceSessionId: string, targetSessionId: string): Promise<void> {
  await cell.current.onSessionForked?.(sourceSessionId, targetSessionId);
}

export function notifyWorkspaceDestroyed(workspaceId: string, root: string, sessionIds: string[]): void {
  workspaceReadScope.forget(workspaceId);
  destroyPanelWorkspace(workspaceId);
  for (const sessionId of sessionIds) {
    sessionReadScope.forget(sessionId);
    destroyPanelContext(sessionId);
  }
  cell.current.onWorkspaceDestroyed?.(workspaceId, root, sessionIds);
}
