import { ref, type Ref } from 'vue';
import type { SessionUrlMode } from '@moonshot-ai/app-core/lib';

export type PluginPageAvailability = 'available' | 'pending' | 'unavailable';

export interface PluginPageRouteController {
  writePluginPageUrl: (pageKey: string, mode: SessionUrlMode) => void;
  restoreSessionFromPluginPage: (mode: 'push' | 'replace') => void;
  isOnPluginPageRoute: () => boolean;
}

export interface PluginPageHostCallbacks {
  checkAvailability: (pageKey: string) => PluginPageAvailability;
  openFromRoute: (pageKey: string) => void;
}

export const activePluginPageKey: Ref<string | null> = ref<string | null>(null);

let activeRouteController: PluginPageRouteController | null = null;
let hostCallbacks: PluginPageHostCallbacks | null = null;

export function bindPluginPageRouteController(
  controller: PluginPageRouteController,
): () => void {
  activeRouteController = controller;
  return () => {
    if (activeRouteController === controller) {
      activeRouteController = null;
    }
  };
}

export function registerPluginPageHostCallbacks(callbacks: PluginPageHostCallbacks): void {
  hostCallbacks = callbacks;
}

export function notifyPluginPageUrlWrite(pageKey: string, mode: SessionUrlMode): void {
  activeRouteController?.writePluginPageUrl(pageKey, mode);
}

export function restoreSessionFromPluginPageRoute(mode: 'push' | 'replace'): void {
  activeRouteController?.restoreSessionFromPluginPage(mode);
}

export function isCurrentlyOnPluginPageRoute(): boolean {
  return activeRouteController?.isOnPluginPageRoute() === true;
}

export function checkPluginPageAvailability(pageKey: string): PluginPageAvailability {
  if (!hostCallbacks) return 'unavailable';
  return hostCallbacks.checkAvailability(pageKey);
}

export function openPluginPageFromRoute(pageKey: string): void {
  if (hostCallbacks) {
    hostCallbacks.openFromRoute(pageKey);
  } else {
    activePluginPageKey.value = pageKey;
  }
}
