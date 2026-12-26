import { computed, nextTick, onMounted, onUnmounted, provide, reactive, ref, watch, watchEffect, type ComputedRef, type Ref } from 'vue';
import { BrowserLiveViewKey } from '../../features';
import type { useMainConversation, usePanelTabs } from '../../client/composables';
import type { BrowserTabPayload } from '../../client/panel';
import type { SessionExecutionState } from '../../client/lib';
import { permissionsStore, projectsStore } from '../../client/stores';
import { createBrowserId } from '../../../shared/browser';
import type { BrowserAgentActivity } from '../../../shared/browser-control';
import { BROWSER_MAIN_AGENT_ID, controllerKey } from '../../../shared/browser-run';
import type { BrowserUiCommandRequest, BrowserUiState } from '../../../shared/browser-automation';
import { watchBrowserControlPresentation } from '../../lib/browserControlPresentation';
import { browserCommandTakesControl, browserControlTurn, createBrowserCommandGate, prepareBrowserExecution } from '../../lib/browserExecutionReadiness';
import { browserControlOutOfView, createBrowserLiveView } from '../../lib/browserLiveView';
import { showBrowserTab } from '../../lib/browserTabVisibility';
import { createBrowserUiCommandQueue, createBrowserUiRequestTracker } from '../../lib/browserUiCommandQueue';
import { getBrowserPageControlBridge, getNativeBrowserAutomationBridge, getNativeBrowserBridge } from '../../lib/nativeBrowser';
import { useThreadExecution } from './agentExecution';
import { BrowserPageControlKey } from './pageControl';
import { createThreadBrowserReporter, reportedPageUrl, type ThreadBrowserPage } from './threadBrowserReports';
import { projectActions } from '../../client/composables/projectActions';

const ACTIVITY_LINGER_MS = 1000;

type MainConversation = ReturnType<typeof useMainConversation>;

export interface BrowserAutomationClient {
  activeSessionId: Readonly<Ref<string | null>>;
  sessions: Readonly<Ref<readonly { id: string; cwd?: string | null }[]>>;
  getSessionExecutionState: MainConversation['sessionExecutionState'];
  awaitSessionExecutionState: MainConversation['awaitSessionExecutionState'];
  retainSessionExecution: MainConversation['retainSessionExecution'];
}

export interface BrowserAutomationOptions {
  client: BrowserAutomationClient;
  panel: ReturnType<typeof usePanelTabs>;
  t: (key: string, params?: Record<string, string>) => string;
  whenLayoutSettled: () => Promise<unknown>;
  syncActiveBrowserBounds: () => void;
  openThread?: (sessionId: string, threadId: string) => void;
}

export function useBrowserAutomation({ client, panel, t, whenLayoutSettled, syncActiveBrowserBounds, openThread }: BrowserAutomationOptions): { outOfView: ComputedRef<boolean> } {
  const threads = useThreadExecution();
  const payloadOf = (tab: { payload?: unknown }): BrowserTabPayload => tab.payload as BrowserTabPayload;

  function executionOf(sessionId: string, agentId?: string, expectedTurnNumber?: number): SessionExecutionState {
    return agentId === undefined || agentId === BROWSER_MAIN_AGENT_ID
      ? client.getSessionExecutionState(sessionId, expectedTurnNumber)
      : threads.state(sessionId, agentId, expectedTurnNumber);
  }

  function retainExecution(sessionId: string, agentId?: string): (() => void) & { ready: Promise<void> } {
    return agentId === undefined || agentId === BROWSER_MAIN_AGENT_ID ? client.retainSessionExecution(sessionId) : threads.retain(sessionId, agentId);
  }

  function awaitExecution(sessionId: string, agentId: string | undefined, timeoutMs: number, turnNumber?: number, signal?: AbortSignal): Promise<SessionExecutionState> {
    return agentId === undefined || agentId === BROWSER_MAIN_AGENT_ID
      ? client.awaitSessionExecutionState(sessionId, timeoutMs, turnNumber, signal)
      : threads.wait(sessionId, agentId, timeoutMs, turnNumber, signal);
  }

  function tabsFor(sessionId: string, agentId?: string) {
    const tabs = panel.sessionBrowserTabs(sessionId);
    if (agentId === undefined) return tabs;
    const others = new Set(tabs.flatMap((tab) => {
      const { controlled, agentId: owner = BROWSER_MAIN_AGENT_ID } = payloadOf(tab);
      return controlled === undefined || owner === agentId ? [] : [owner];
    }));
    return tabs.filter(tab => !others.has(payloadOf(tab).agentId ?? ''));
  }

  function browserAutomationUiState(sessionId: string, mainTurnNumber?: number, agentId?: string): BrowserUiState {
    panel.syncBrowserControls(executionOf);
    const tabs = tabsFor(sessionId, agentId);
    const execution = executionOf(sessionId, agentId, mainTurnNumber);
    const controlled = tabs.find(tab => {
      const control = payloadOf(tab).controlled;
      return control?.status === 'running' && (agentId === undefined || payloadOf(tab).agentId === agentId) && (mainTurnNumber === undefined ||
        (control.controller === undefined && execution.status === 'running' && control.turnId === execution.turnId));
    });
    const controller = controlled === undefined ? undefined : (controlled.payload as BrowserTabPayload).controlled?.controller;
    const viewing = sessionId === client.activeSessionId.value;
    const active = panel.activeTab.value;
    return {
      panelVisible: viewing && panel.panelVisible.value,
      activeTabId: viewing && active?.type === 'browser' && (agentId === undefined || tabs.some(tab => tab.id === active.id)) ? active.id : null,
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
  const blockedAgents = new Set<string>();
  const pageKey = (sessionId: string, agentId?: string): string => agentId === undefined ? sessionId : controllerKey({ sessionId, agentId });
  const agentOfKey = new Map<string, { sessionId: string; agentId: string }>();
  const browserCommandGate = createBrowserCommandGate({
    watchResolving: (key, ended) => {
      const owner = agentOfKey.get(key);
      const resolving = () => (owner === undefined ? executionOf(key) : executionOf(owner.sessionId, owner.agentId)).resolving === true;
      return watch(resolving, (value) => { if (!value) ended(); }, { flush: 'sync' });
    },
  });

  async function handleBrowserAutomationUiRequest(request: BrowserUiCommandRequest, receivedAt: number): Promise<void> {
    const bridge = getNativeBrowserAutomationBridge();
    if (bridge === null || !browserUiRequests.isLive(request.requestId)) return;
    let releaseExecution: (() => void) | undefined;
    try {
      await panel.browserPersistenceReady;
      const { command, sessionId, agentId } = request;
      const controller = 'controller' in request ? request.controller : undefined;
      const mainTurnNumber = 'mainTurnNumber' in request ? request.mainTurnNumber : undefined;
      const signal = browserUiRequests.signal(request.requestId);
      if (!signal) return;
      if (sessionId === undefined) throw new Error('Browser request has no session identity.');
      if (agentId !== undefined) agentOfKey.set(pageKey(sessionId, agentId), { sessionId, agentId });
      releaseExecution = await browserCommandGate.enter(command.action, pageKey(sessionId, agentId), {
        receivedAt,
        controlled: agentId === undefined
          ? panel.isBrowserSessionControlled(sessionId)
          : panel.sessionBrowserTabs(sessionId).some(tab => payloadOf(tab).agentId === agentId && payloadOf(tab).controlled !== undefined),
        resolving: () => executionOf(sessionId, agentId).resolving === true,
        prepare: timeoutMs => prepareBrowserExecution(
          () => retainExecution(sessionId, agentId),
          timeoutMs,
          remainingMs => awaitExecution(sessionId, agentId, remainingMs, mainTurnNumber, signal),
          signal,
        ),
      }, controller !== undefined);
      if (!browserUiRequests.isLive(request.requestId)) return;
      panel.syncBrowserControls(executionOf);
      const controlTurn = () => controller === undefined
        ? browserControlTurn(mainTurnNumber, executionOf(sessionId, agentId, mainTurnNumber), agentId === undefined ? blockedBrowserSessions.has(sessionId) : blockedAgents.has(pageKey(sessionId, agentId)))
        : String(controller.run.turnId);
      if (command.action === 'activate_panel' || command.action === 'switch_tab') {
        showBrowserTab(panel, sessionId, client.activeSessionId.value, command.action === 'switch_tab' ? command.tabId : undefined);
        await nextTick();
        await whenLayoutSettled();
        syncActiveBrowserBounds();
      } else if (command.action === 'create_tab') {
        const turnId = controlTurn();
        const tab = panel.addSessionBrowserTab(sessionId, { browserId: createBrowserId(), ...(agentId === undefined ? {} : { agentId }) });
        panel.controlBrowserTab(sessionId, tab.id, turnId, controller, agentId);
      } else if (command.action !== 'get_state') {
        const target = tabsFor(sessionId, agentId).find(tab => tab.id === command.tabId);
        if (target === undefined) throw new Error(`Browser tab "${command.tabId}" does not exist.`);
        if (command.action === 'activate_tab') {
          panel.controlBrowserTab(sessionId, target.id, controlTurn(), controller, agentId);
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
      const state = browserAutomationUiState(sessionId, mainTurnNumber, agentId);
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
      void enqueueBrowserUiCommand(pageKey(request.sessionId ?? '', request.agentId), () => handleBrowserAutomationUiRequest(request, receivedAt));
    });
  });
  onUnmounted(() => offUiRequest?.());

  watchEffect(() => panel.syncBrowserControls(executionOf));
  if (getNativeBrowserBridge() !== null) provide(BrowserLiveViewKey, createBrowserLiveView(panel, () => client.activeSessionId.value));
  const outOfView = computed(() => browserControlOutOfView(panel, client.activeSessionId.value));
  const heldPages = ref<ReadonlySet<string>>(new Set());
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
        turnId: controller !== undefined ? String(controller.run.turnId) : payload.agentId === undefined ? execution.turnId : payload.controlled?.turnId ?? null,
        status: payload.controlled?.status ?? 'idle' as const,
        ...(controller === undefined ? {} : { controller }),
        ...(payload.agentId === undefined ? {} : { agentId: payload.agentId }),
      };
    }));
  }, t, state => {
    heldPages.value = new Set(state.held?.map(page => page.browserId));
    blockedAgents.clear();
    for (const { sessionId, agentId } of state.agents ?? []) {
      blockedAgents.add(pageKey(sessionId, agentId));
      panel.releaseBrowserMainControl(sessionId, agentId);
    }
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
    const wanted = new Map(panel.controlledBrowserSessions().flatMap(sessionId => panel.sessionBrowserTabs(sessionId)
      .filter(tab => payloadOf(tab).controlled !== undefined)
      .map(tab => [pageKey(sessionId, payloadOf(tab).agentId), { sessionId, agentId: payloadOf(tab).agentId }] as const)));
    for (const [key, release] of browserExecutionLeases) {
      if (wanted.has(key)) continue;
      release();
      browserExecutionLeases.delete(key);
    }
    for (const [key, { sessionId, agentId }] of wanted) {
      if (!browserExecutionLeases.has(key)) browserExecutionLeases.set(key, retainExecution(sessionId, agentId));
    }
  });
  onUnmounted(() => {
    for (const release of browserExecutionLeases.values()) release();
  });

  const pageBridge = getBrowserPageControlBridge();
  if (pageBridge !== null) {
    const activities = reactive(new Map<string, BrowserAgentActivity>());
    const activityTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const refusals = reactive(new Map<string, number>());
    const urls = reactive(new Map<string, string>());
    const pages = computed(() => new Map(panel.controlledBrowserSessions().flatMap(sessionId => panel.sessionBrowserTabs(sessionId).flatMap((tab) => {
      const { browserId, agentId, controlled } = payloadOf(tab);
      return agentId === undefined || controlled === undefined ? [] : [[browserId, { sessionId, agentId }] as const];
    }))));
    const threadsOf = (sessionId: string) => projectsStore().threadsFor(sessionId);
    const controlOf = (browserId: string) => heldPages.value.has(browserId) ? 'user' as const : 'thread' as const;

    const offActivity = pageBridge.onBrowserAgentActivity((event) => {
      if (event.refused === true) refusals.set(event.browserId, (refusals.get(event.browserId) ?? 0) + 1);
      clearTimeout(activityTimers.get(event.browserId));
      if (event.activity !== null) activities.set(event.browserId, event);
      else activityTimers.set(event.browserId, setTimeout(() => { activities.delete(event.browserId); }, ACTIVITY_LINGER_MS));
    });
    const offState = getNativeBrowserBridge()?.onBrowserState((browserId, state) => { if (pages.value.has(browserId)) urls.set(browserId, state.url); });
    watch(pages, (current) => {
      for (const known of [activities, refusals, urls]) for (const browserId of known.keys()) if (!current.has(browserId)) known.delete(browserId);
      for (const browserId of current.keys()) {
        if (urls.has(browserId)) continue;
        void getNativeBrowserBridge()?.getBrowserState(browserId).then((state) => { if (pages.value.has(browserId) && !urls.has(browserId)) urls.set(browserId, state.url); }).catch(() => undefined);
      }
    }, { immediate: true });

    provide(BrowserPageControlKey, {
      stateOf(browserId) {
        const page = pages.value.get(browserId);
        if (page === undefined) return null;
        const activity = activities.get(browserId);
        const name = activity?.activity === null || activity === undefined ? undefined : t(`browser.controlActivities.${activity.activity}`);
        const threadTitle = threadsOf(page.sessionId).find(thread => thread.id === page.agentId)?.title;
        return {
          agentId: page.agentId,
          ...(threadTitle === undefined ? {} : { threadTitle }),
          control: controlOf(browserId),
          ...(name === undefined ? {} : { activity: activity?.target === undefined ? name : t('browser.controlActivityTarget', { activity: name, target: activity.target }) }),
          refusals: refusals.get(browserId) ?? 0,
        };
      },
      takeOver: (browserId) => { void pageBridge.browserTakeOver(browserId); },
      handBack: (browserId) => { void pageBridge.browserHandBack(browserId); },
      ...(openThread === undefined ? {} : { openThread: (browserId: string) => {
        const page = pages.value.get(browserId);
        if (page !== undefined && page.agentId !== BROWSER_MAIN_AGENT_ID) openThread(page.sessionId, page.agentId);
      } }),
    });

    const reporter = createThreadBrowserReporter(async (sessionId, threadId, report) => projectActions().setThreadBrowser(sessionId, threadId, report));
    watchEffect(() => {
      const controlled: ThreadBrowserPage[] = [...pages.value].flatMap(([browserId, { sessionId, agentId }]) => {
        if (agentId === BROWSER_MAIN_AGENT_ID) return [];
        const url = reportedPageUrl(urls.get(browserId) ?? '');
        return [{ sessionId, threadId: agentId, browserId, ...(url === undefined ? {} : { url }), control: controlOf(browserId) }];
      });
      const activeSessionId = client.activeSessionId.value;
      const known = activeSessionId === null || activeSessionId === undefined ? [] : threadsOf(activeSessionId)
        .flatMap(thread => thread.browser === undefined ? [] : [{ sessionId: activeSessionId, threadId: thread.id, browserId: thread.browser.browserId }]);
      reporter.update(controlled, known);
    });
    onUnmounted(() => {
      offActivity();
      offState?.();
      reporter.dispose();
      for (const timer of activityTimers.values()) clearTimeout(timer);
    });
  }

  return { outOfView };
}
