import { nextTick, onMounted, onUnmounted, watch } from 'vue';
import { useThreadExecution } from '../components/browser/agentExecution';
import { createBrowserId } from '../../shared/browser';
import type { BrowserUiCommandRequest, BrowserUiState } from '../../shared/browser-automation';
import { useActiveSession, useMainConversation, useSessionViews, type usePanelTabs } from '../client/composables';
import type { BrowserTabPayload } from '../client/panel';
import { permissionsStore } from '../client/stores';
import { browserCommandTakesControl, browserControlTurn, createBrowserCommandGate, prepareBrowserExecution } from '../lib/browserExecutionReadiness';
import { showBrowserTab } from '../lib/browserTabVisibility';
import { createBrowserUiCommandQueue, createBrowserUiRequestTracker } from '../lib/browserUiCommandQueue';
import { getNativeBrowserAutomationBridge, getNativeBrowserBridge } from '../lib/nativeBrowser';

type AutomationPanel = Pick<
  ReturnType<typeof usePanelTabs>,
  | 'activeTab'
  | 'panelVisible'
  | 'activateTab'
  | 'browserPersistenceReady'
  | 'sessionBrowserTabs'
  | 'addSessionBrowserTab'
  | 'closeSessionBrowserTab'
  | 'controlBrowserTab'
  | 'releaseBrowserTab'
  | 'isBrowserSessionControlled'
  | 'syncBrowserControls'
>;

export interface BrowserAutomationOptions {
  panel: AutomationPanel;
  isTakenOver: (sessionId: string) => boolean;
  whenLayoutSettled: () => Promise<unknown>;
  syncActiveBrowserBounds: () => void;
}

export function useBrowserAutomation({ panel, isTakenOver, whenLayoutSettled, syncActiveBrowserBounds }: BrowserAutomationOptions): void {
  const { activeSessionId } = useActiveSession();
  const { sessions } = useSessionViews();
  const { retainSessionExecution, sessionExecutionState, awaitSessionExecutionState } = useMainConversation();
  const threadExecution = useThreadExecution();
  const syncExecutionState = (sessionId: string, agentId?: string) =>
    agentId === undefined ? sessionExecutionState(sessionId) : threadExecution.state(sessionId, agentId);

  function automationState(sessionId: string, mainTurnNumber?: number): BrowserUiState {
    panel.syncBrowserControls(syncExecutionState);
    const tabs = panel.sessionBrowserTabs(sessionId);
    const execution = sessionExecutionState(sessionId, mainTurnNumber);
    const controlled = tabs.find(tab => {
      const control = (tab.payload as BrowserTabPayload).controlled;
      return control?.status === 'running' && (mainTurnNumber === undefined ||
        (control.controller === undefined && execution.status === 'running' && control.turnId === execution.turnId));
    });
    const controller = controlled === undefined ? undefined : (controlled.payload as BrowserTabPayload).controlled?.controller;
    const viewing = sessionId === activeSessionId.value;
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
      workspaceRoot: sessions.value.find(session => session.id === sessionId)?.cwd ?? null,
      permissionMode: permissionsStore().forSession(sessionId) ?? 'manual',
    };
  }

  const enqueue = createBrowserUiCommandQueue();
  const requests = createBrowserUiRequestTracker();
  const sessionResolving = (sessionId: string): boolean => sessionExecutionState(sessionId).resolving === true;
  const commandGate = createBrowserCommandGate({
    watchResolving: (sessionId, ended) => watch(() => sessionResolving(sessionId), resolving => { if (!resolving) ended(); }, { flush: 'sync' }),
  });

  async function handleRequest(request: BrowserUiCommandRequest, receivedAt: number): Promise<void> {
    const bridge = getNativeBrowserAutomationBridge();
    if (bridge === null || !requests.isLive(request.requestId)) return;
    let releaseExecution: (() => void) | undefined;
    try {
      await panel.browserPersistenceReady;
      const { command, sessionId } = request;
      const controller = 'controller' in request ? request.controller : undefined;
      const mainTurnNumber = 'mainTurnNumber' in request ? request.mainTurnNumber : undefined;
      const signal = requests.signal(request.requestId);
      if (!signal) return;
      if (sessionId === undefined) throw new Error('Browser request has no session identity.');
      releaseExecution = await commandGate.enter(command.action, sessionId, {
        receivedAt,
        controlled: panel.isBrowserSessionControlled(sessionId),
        resolving: () => sessionResolving(sessionId),
        prepare: timeoutMs => prepareBrowserExecution(
          () => retainSessionExecution(sessionId),
          timeoutMs,
          remainingMs => awaitSessionExecutionState(sessionId, remainingMs, mainTurnNumber, signal),
          signal,
        ),
      }, controller !== undefined);
      if (!requests.isLive(request.requestId)) return;
      panel.syncBrowserControls(syncExecutionState);
      const controlTurn = () => controller === undefined
        ? browserControlTurn(mainTurnNumber, sessionExecutionState(sessionId, mainTurnNumber), isTakenOver(sessionId))
        : String(controller.run.turnId);
      if (command.action === 'activate_panel' || command.action === 'switch_tab') {
        showBrowserTab(panel, sessionId, activeSessionId.value, command.action === 'switch_tab' ? command.tabId : undefined);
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
      if (!requests.isLive(request.requestId)) return;
      const state = automationState(sessionId, mainTurnNumber);
      if (browserCommandTakesControl(command.action) && (state.controlledTabId === null ||
        (command.action === 'activate_tab' && state.controlledTabId !== command.tabId))) {
        throw new Error('Browser control changed; request a new operation under the current control.');
      }
      bridge.browserAutomationUiRespond({ requestId: request.requestId, ok: true, state });
    } catch (error) {
      if (!requests.isLive(request.requestId)) return;
      bridge.browserAutomationUiRespond({ requestId: request.requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      requests.cancel(request.requestId);
      releaseExecution?.();
    }
  }

  let offRequest: (() => void) | undefined;
  onMounted(() => {
    offRequest = getNativeBrowserAutomationBridge()?.onBrowserAutomationUiRequest((request) => {
      if ('cancel' in request) {
        requests.cancel(request.requestId);
        return;
      }
      requests.accept(request.requestId);
      const receivedAt = Date.now();
      void enqueue(request.sessionId ?? '', () => handleRequest(request, receivedAt));
    });
  });
  onUnmounted(() => offRequest?.());
}
