import { destroyPanelContext, destroyPanelWorkspace } from '../panel/panelPersistence';
import { resetObservationScopes, sessionReadScope, workspaceReadScope } from './observationScope';

import type { Translator } from '@moonshot-ai/app-core/contracts';

export interface KimiClientDeps {
  t: Translator;
  onSessionDestroyed?: (sessionId: string) => void;
  onSessionDeleted?: (sessionId: string) => void;
  onSessionForked?: (sourceSessionId: string, targetSessionId: string) => Promise<void> | void;
  onWorkspaceDestroyed?: (workspaceId: string, root: string, sessionIds: string[]) => void;
}

const defaultDeps: KimiClientDeps = {
  t: (key) => key,
};

let currentDeps: KimiClientDeps = defaultDeps;

export function setKimiClientDeps(deps: KimiClientDeps): void {
  resetObservationScopes();
  currentDeps = deps;
}

export function resetKimiClientDeps(): void {
  resetObservationScopes();
  currentDeps = defaultDeps;
}

export function t(key: string, params?: Record<string, unknown>): string {
  return currentDeps.t(key, params);
}

export function notifySessionDestroyed(sessionId: string): void {
  sessionReadScope.forget(sessionId);
  destroyPanelContext(sessionId);
  currentDeps.onSessionDestroyed?.(sessionId);
}

export function notifySessionDeleted(sessionId: string): void {
  currentDeps.onSessionDeleted?.(sessionId);
}

export async function notifySessionForked(sourceSessionId: string, targetSessionId: string): Promise<void> {
  await currentDeps.onSessionForked?.(sourceSessionId, targetSessionId);
}

export function notifyWorkspaceDestroyed(workspaceId: string, root: string, sessionIds: string[]): void {
  workspaceReadScope.forget(workspaceId);
  destroyPanelWorkspace(workspaceId);
  for (const sessionId of sessionIds) {
    sessionReadScope.forget(sessionId);
    destroyPanelContext(sessionId);
  }
  currentDeps.onWorkspaceDestroyed?.(workspaceId, root, sessionIds);
}
