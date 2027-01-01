import { destroyPanelContext, destroyPanelWorkspace } from '../panel/panelPersistence';
import { sessionReadScope, workspaceReadScope } from './observationScope';
import { clearPendingSessionResume } from './sessionOccupancy';
import { sessionAccessStore } from '../stores/sessionAccess';

export interface SessionLifecycleHandlers {
  onSessionDestroyed?(sessionId: string): void;
  onSessionDeleted?(sessionId: string): void;
  onSessionForked?(sourceSessionId: string, targetSessionId: string): Promise<void> | void;
  onWorkspaceDestroyed?(workspaceId: string, root: string, sessionIds: string[]): void;
}

let currentHandlers: SessionLifecycleHandlers | null = null;

export function setSessionLifecycleHandlers(handlers: SessionLifecycleHandlers | null): void {
  currentHandlers = handlers;
}

export function notifySessionDestroyed(sessionId: string): void {
  clearPendingSessionResume(sessionId);
  sessionAccessStore().clearReadOnly(sessionId);
  sessionReadScope.forget(sessionId);
  destroyPanelContext(sessionId);
  currentHandlers?.onSessionDestroyed?.(sessionId);
}

export function notifySessionDeleted(sessionId: string): void {
  currentHandlers?.onSessionDeleted?.(sessionId);
}

export async function notifySessionForked(sourceSessionId: string, targetSessionId: string): Promise<void> {
  await currentHandlers?.onSessionForked?.(sourceSessionId, targetSessionId);
}

export function notifyWorkspaceDestroyed(workspaceId: string, root: string, sessionIds: string[]): void {
  workspaceReadScope.forget(workspaceId);
  destroyPanelWorkspace(workspaceId);
  for (const sessionId of sessionIds) {
    sessionReadScope.forget(sessionId);
    destroyPanelContext(sessionId);
  }
  currentHandlers?.onWorkspaceDestroyed?.(workspaceId, root, sessionIds);
}
