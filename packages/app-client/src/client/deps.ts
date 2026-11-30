import { destroyPanelContext, destroyPanelWorkspace } from '../panel/panelPersistence';
import { resetObservationScopes, sessionReadScope, workspaceReadScope } from './observationScope';

import type { AppEvent } from '@moonshot-ai/app-core/api';
import type { Translator } from '@moonshot-ai/app-core/contracts';

export type SessionCreatedSource =
  | 'sidebar'
  | 'shortcut'
  | 'menu'
  | 'jump_list'
  | 'tray'
  | 'notification'
  | 'search'
  | 'slash_command'
  | 'deep_link';

export interface KimiClientDeps {
  t: Translator;
  traceClientEvent?: (label: string, detail?: unknown) => void;
  traceKeyEvent?: (event: string, info?: Record<string, unknown>) => void;
  sessionExportTraceToJsonl?: () => string;
  onSessionDestroyed?: (sessionId: string) => void;
  onSessionDeleted?: (sessionId: string) => void;
  onSessionForked?: (sourceSessionId: string, targetSessionId: string) => Promise<void> | void;
  onWorkspaceDestroyed?: (workspaceId: string, root: string, sessionIds: string[]) => void;
  consumeSessionIntent?: (fallback: SessionCreatedSource) => SessionCreatedSource;
  onPluginsShelfEvent?: (event: AppEvent) => void;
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

export function traceClientEvent(label: string, detail?: unknown): void {
  currentDeps.traceClientEvent?.(label, detail);
}

export function traceKeyEvent(event: string, info?: Record<string, unknown>): void {
  currentDeps.traceKeyEvent?.(event, info);
}

export function sessionExportTraceToJsonl(): string {
  return currentDeps.sessionExportTraceToJsonl?.() ?? '';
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

export function consumeSessionIntent(fallback: SessionCreatedSource): SessionCreatedSource {
  return currentDeps.consumeSessionIntent?.(fallback) ?? fallback;
}

export function notifyPluginsShelfEvent(event: AppEvent): boolean {
  if (!currentDeps.onPluginsShelfEvent) return false;
  currentDeps.onPluginsShelfEvent(event);
  return true;
}

let archivedSettingsOpener: (() => void) | null = null;

export function registerArchivedSettingsOpener(opener: () => void): void {
  archivedSettingsOpener = opener;
}

export function openArchivedSettings(): void {
  archivedSettingsOpener?.();
}

let modelPickerOpener: ((sessionId?: string) => Promise<void>) | null = null;

export function registerModelPickerOpener(opener: (sessionId?: string) => Promise<void>): void {
  modelPickerOpener = opener;
}

export async function openModelPicker(sessionId?: string): Promise<void> {
  await modelPickerOpener?.(sessionId);
}
