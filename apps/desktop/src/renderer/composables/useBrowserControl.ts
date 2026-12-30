import { computed, onUnmounted, provide, watch, watchEffect } from 'vue';
import { useThreadExecution } from '../components/browser/agentExecution';
import { useActiveSession, useMainConversation, type usePanelTabs } from '../client/composables';
import type { BrowserTabPayload } from '../client/panel';
import type { Translator } from '../core/contracts';
import { BrowserFaviconSourceKey, BrowserLiveViewKey } from '../features';
import { watchBrowserControlPresentation } from '../lib/browserControlPresentation';
import { browserFaviconSignature, createBrowserFaviconSource } from '../lib/browserFavicons';
import { browserControlOutOfView, createBrowserLiveView } from '../lib/browserLiveView';
import { getNativeBrowserBridge } from '../lib/nativeBrowser';

type ControlPanel = Pick<
  ReturnType<typeof usePanelTabs>,
  | 'panelTabs'
  | 'panelVisible'
  | 'activeTab'
  | 'activateTab'
  | 'sessionBrowserTabs'
  | 'syncBrowserControls'
  | 'controlledBrowserSessions'
  | 'releaseBrowserMainControl'
  | 'releaseBrowserRun'
>;

export function useBrowserControl(panel: ControlPanel, t: Translator) {
  const { activeSessionId } = useActiveSession();
  const { retainSessionExecution, sessionExecutionState } = useMainConversation();
  const threadExecution = useThreadExecution();
  const syncExecutionState = (sessionId: string, agentId?: string) =>
    agentId === undefined ? sessionExecutionState(sessionId) : threadExecution.state(sessionId, agentId);
  const nativeBridge = getNativeBrowserBridge();

  watchEffect(() => panel.syncBrowserControls(syncExecutionState));
  if (nativeBridge !== null) {
    const favicons = createBrowserFaviconSource(() => nativeBridge.browserGetData());
    provide(BrowserFaviconSourceKey, favicons);
    provide(BrowserLiveViewKey, createBrowserLiveView(panel, () => activeSessionId.value));
    watch(
      () => browserFaviconSignature(panel.panelTabs.value.flatMap((tab) => tab.type === 'browser'
        ? [{ id: tab.id, favicon: (tab.payload as BrowserTabPayload).favicon }]
        : [])),
      () => favicons.reload(),
    );
  }
  const browserOutOfView = computed(() => browserControlOutOfView(panel, activeSessionId.value));

  const takenOverSessions = new Set<string>();
  const stopPresentation = watchBrowserControlPresentation(() => {
    const sessions = new Set(panel.controlledBrowserSessions());
    if (activeSessionId.value) sessions.add(activeSessionId.value);
    return [...sessions].flatMap(sessionId => panel.sessionBrowserTabs(sessionId).map(tab => {
      const payload = tab.payload as BrowserTabPayload;
      const execution = sessionExecutionState(sessionId);
      const controller = payload.controlled?.controller;
      return {
        browserId: payload.browserId,
        sessionId,
        turnId: controller === undefined ? execution.turnId : String(controller.run.turnId),
        status: payload.controlled?.status ?? 'idle' as const,
        ...(controller === undefined ? {} : { controller }),
      };
    }));
  }, t, state => {
    takenOverSessions.clear();
    for (const sessionId of state.sessionIds) {
      takenOverSessions.add(sessionId);
      if (panel.controlledBrowserSessions().includes(sessionId)) panel.releaseBrowserMainControl(sessionId);
    }
    for (const { sessionId, run } of state.runs) panel.releaseBrowserRun(sessionId, run);
  });
  onUnmounted(stopPresentation);

  const executionLeases = new Map<string, () => void>();
  watchEffect(() => {
    const sessions = new Set(panel.controlledBrowserSessions());
    for (const [sessionId, release] of executionLeases) {
      if (sessions.has(sessionId)) continue;
      release();
      executionLeases.delete(sessionId);
    }
    for (const sessionId of sessions) {
      if (!executionLeases.has(sessionId)) executionLeases.set(sessionId, retainSessionExecution(sessionId));
    }
  });
  onUnmounted(() => {
    for (const release of executionLeases.values()) release();
  });

  return { browserOutOfView, isTakenOver: (sessionId: string): boolean => takenOverSessions.has(sessionId) };
}
