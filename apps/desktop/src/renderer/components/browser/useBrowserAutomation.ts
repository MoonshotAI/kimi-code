import { computed, nextTick, onMounted, onUnmounted, provide, watch, watchEffect, type ComputedRef } from 'vue';
import { BrowserLiveViewKey } from '@moonshot-ai/app-components';
import type { useKimiWebClient } from '@moonshot-ai/app-client/client';
import type { usePanelTabs } from '@moonshot-ai/app-client/composables';
import type { BrowserTabPayload } from '@moonshot-ai/app-client/panel';
import { permissionsStore } from '@moonshot-ai/app-client/stores';
import { createBrowserId } from '../../../shared/browser';
import type { BrowserUiCommandRequest, BrowserUiState } from '../../../shared/browser-automation';
import { watchBrowserControlPresentation } from '../../lib/browserControlPresentation';
import { browserCommandTakesControl, browserControlTurn, createBrowserCommandGate, prepareBrowserExecution } from '../../lib/browserExecutionReadiness';
import { browserControlOutOfView, createBrowserLiveView } from '../../lib/browserLiveView';
import { showBrowserTab } from '../../lib/browserTabVisibility';
import { createBrowserUiCommandQueue, createBrowserUiRequestTracker } from '../../lib/browserUiCommandQueue';
import { getNativeBrowserAutomationBridge, getNativeBrowserBridge } from '../../lib/nativeBrowser';

export interface BrowserAutomationOptions {
  client: Pick<ReturnType<typeof useKimiWebClient>, 'activeSessionId' | 'sessions' | 'getSessionExecutionState' | 'awaitSessionExecutionState' | 'retainSessionExecution'>;
  panel: ReturnType<typeof usePanelTabs>;
  t: (key: string, params?: Record<string, string>) => string;
  whenLayoutSettled: () => Promise<unknown>;
  syncActiveBrowserBounds: () => void;
}

export function useBrowserAutomation({ client, panel, t, whenLayoutSettled, syncActiveBrowserBounds }: BrowserAutomationOptions): { outOfView: ComputedRef<boolean> } {
  const executionOf = (sessionId: string) => client.getSessionExecutionState(sessionId);
  function browserAutomationUiState(sessionId: string, mainTurnNumber?: number): BrowserUiState {
    panel.syncBrowserControls(executionOf);
    const tabs = panel.sessionBrowserTabs(sessionId);
    const execution = client.getSessionExecutionState(sessionId, mainTurnNumber);
    const controlled = tabs.find(tab => {
      const control = (tab.payload as BrowserTabPayload).controlled;
      return control?.status === 'running' && (mainTurnNumber === undefined ||
        (control.controller === undefined && execution.status === 'running' && control.turnId === execution.turnId));
    });
    const controller = controlled === undefined ? undefined : (controlled.payload as BrowserTabPayload).controlled?.controller;
    const viewing = sessionId === client.activeSessionId.value;
    const active = panel.activeTab.value;
    return {
      panelVisible: viewing && panel.panelVisible.value,
      activeTabId: viewing && active?.type === 'browser' ? active.id : null,
      ...(controlled === undefined
        ? { controlledTabId: null, controlledLeaseId: null }
        : { controlledTabId: controlled.id, controlledLeaseId: (controlled.payload as BrowserTabPayload).controlled!.leaseId }),
      ...(controller === undefined ? {} : { controlledController: controller }),
      turnId: execution.turnId,
      tabs: tabs.map(tab => ({ tabId: tab.id, browserId: (tab.payload as BrowserTabPayload).browserId })),
      workspaceRoot: client.sessions.value.find(session => session.id === sessionId)?.cwd ?? null,
      permissionMode: permissionsStore().forSession(sessionId) ?? 'manual',
    };
  }

  const enqueueBrowserUiCommand = createBrowserUiCommandQueue();
  const browserUiRequests = createBrowserUiRequestTracker();
  const blockedBrowserSessions = new Set<string>();
  const sessionResolving = (sessionId: string): boolean => client.getSessionExecutionState(sessionId).resolving === true;
  const browserCommandGate = createBrowserCommandGate({
    watchResolving: (sessionId, ended) => watch(() => sessionResolving(sessionId), resolving => { if (!resolving) ended(); }, { flush: 'sync' }),
  });

  async function handleBrowserAutomationUiRequest(request: BrowserUiCommandRequest, receivedAt: number): Promise<void> {
    const bridge = getNativeBrowserAutomationBridge();
    if (bridge === null || !browserUiRequests.isLive(request.requestId)) return;
    let releaseExecution: (() => void) | undefined;
    try {
      await panel.browserPersistenceReady;
      const { command, sessionId } = request;
      const controller = 'controller' in request ? request.controller : undefined;
      const mainTurnNumber = 'mainTurnNumber' in request ? request.mainTurnNumber : undefined;
      const signal = browserUiRequests.signal(request.requestId);
      if (!signal) return;
      if (sessionId === undefined) throw new Error('Browser request has no session identity.');
      releaseExecution = await browserCommandGate.enter(command.action, sessionId, {
        receivedAt,
        controlled: panel.isBrowserSessionControlled(sessionId),
        resolving: () => sessionResolving(sessionId),
        prepare: timeoutMs => prepareBrowserExecution(
          () => client.retainSessionExecution(sessionId),
          timeoutMs,
          remainingMs => client.awaitSessionExecutionState(sessionId, remainingMs, mainTurnNumber, signal),
          signal,
        ),
      }, controller !== undefined);
      if (!browserUiRequests.isLive(request.requestId)) return;
      panel.syncBrowserControls(executionOf);
      const controlTurn = () => controller === undefined
        ? browserControlTurn(mainTurnNumber, client.getSessionExecutionState(sessionId, mainTurnNumber), blockedBrowserSessions.has(sessionId))
        : String(controller.run.turnId);
      if (command.action === 'activate_panel' || command.action === 'switch_tab') {
        showBrowserTab(panel, sessionId, client.activeSessionId.value, command.action === 'switch_tab' ? command.tabId : undefined);
        await nextTick();
        await whenLayoutSettled();
        syncActiveBrowserBounds();
      } else if (command.action === 'create_tab') {
        const turnId = controlTurn();
        const tab = panel.addSessionBrowserTab(sessionId, { browserId: createBrowserId() });
        panel.controlBrowserTab(sessionId, tab.id, turnId, controller);
      } else if (command.action !== 'get_state') {
        const target = panel.sessionBrowserTabs(sessionId).find(tab => tab.id === command.tabId);
        if (target === undefined) throw new Error(`Browser tab "${command.tabId}" does not exist.`);
        if (command.action === 'activate_tab') {
          panel.controlBrowserTab(sessionId, target.id, controlTurn(), controller);
          await getNativeBrowserBridge()?.getBrowserState((target.payload as BrowserTabPayload).browserId);
        }
        else if (command.action === 'release_tab' || command.action === 'close_tab') {
          controlTurn();
          const completed = command.action === 'release_tab'
            ? panel.releaseBrowserTab(sessionId, target.id, command.expectedLeaseId)
            : panel.closeSessionBrowserTab(sessionId, target.id, command.expectedLeaseId);
          if (!completed) throw new Error('Browser control changed; request a new operation under the current control.');
        }
      }
      await nextTick();
      if (!browserUiRequests.isLive(request.requestId)) return;
      const state = browserAutomationUiState(sessionId, mainTurnNumber);
      if (browserCommandTakesControl(command.action) && (state.controlledTabId === null ||
        (command.action === 'activate_tab' && state.controlledTabId !== command.tabId))) {
        throw new Error('Browser control changed; request a new operation under the current control.');
      }
      bridge.browserAutomationUiRespond({ requestId: request.requestId, ok: true, state });
    } catch (error) {
      if (!browserUiRequests.isLive(request.requestId)) return;
      bridge.browserAutomationUiRespond({ requestId: request.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      browserUiRequests.cancel(request.requestId);
      releaseExecution?.();
    }
  }

  const bridge = getNativeBrowserAutomationBridge();
  let offUiRequest: (() => void) | undefined;
  onMounted(() => {
    offUiRequest = bridge?.onBrowserAutomationUiRequest((request) => {
      if ('cancel' in request) {
        browserUiRequests.cancel(request.requestId);
        return;
      }
      browserUiRequests.accept(request.requestId);
      const receivedAt = Date.now();
      void enqueueBrowserUiCommand(request.sessionId ?? '', () => handleBrowserAutomationUiRequest(request, receivedAt));
    });
  });
  onUnmounted(() => offUiRequest?.());

  watchEffect(() => panel.syncBrowserControls(executionOf));
  if (getNativeBrowserBridge() !== null) provide(BrowserLiveViewKey, createBrowserLiveView(panel, () => client.activeSessionId.value));
  const outOfView = computed(() => browserControlOutOfView(panel, client.activeSessionId.value));
  const stopBrowserControlPresentation = watchBrowserControlPresentation(() => {
    const sessions = new Set(panel.controlledBrowserSessions());
    if (client.activeSessionId.value) sessions.add(client.activeSessionId.value);
    return [...sessions].flatMap(sessionId => panel.sessionBrowserTabs(sessionId).map(tab => {
      const payload = tab.payload as BrowserTabPayload;
      const execution = client.getSessionExecutionState(sessionId);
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
    blockedBrowserSessions.clear();
    for (const sessionId of state.sessionIds) {
      blockedBrowserSessions.add(sessionId);
      if (panel.controlledBrowserSessions().includes(sessionId)) panel.releaseBrowserMainControl(sessionId);
    }
    for (const { sessionId, run } of state.runs) panel.releaseBrowserRun(sessionId, run);
  });
  onUnmounted(stopBrowserControlPresentation);
  const browserExecutionLeases = new Map<string, () => void>();
  watchEffect(() => {
    const sessions = new Set(panel.controlledBrowserSessions());
    for (const [sessionId, release] of browserExecutionLeases) {
      if (sessions.has(sessionId)) continue;
      release();
      browserExecutionLeases.delete(sessionId);
    }
    for (const sessionId of sessions) {
      if (!browserExecutionLeases.has(sessionId)) browserExecutionLeases.set(sessionId, client.retainSessionExecution(sessionId));
    }
  });
  onUnmounted(() => {
    for (const release of browserExecutionLeases.values()) release();
  });

  return { outOfView };
}
