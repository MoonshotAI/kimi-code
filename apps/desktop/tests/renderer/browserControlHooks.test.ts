// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { createApp, defineComponent, h, nextTick, ref, shallowRef, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserUiRequest, BrowserUiResponse } from '../../src/shared/browser-automation';
import type { BrowserControlOwnership } from '../../src/shared/browser-control';

const execution = vi.hoisted(() => ({
  state: { status: 'running', turnId: 'turn-1' } as { status: string; turnId: string | null },
  release: vi.fn(),
}));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/client/composables')>()),
  useActiveSession: () => ({ activeSessionId: ref('s1') }),
  useMainConversation: () => ({
    sessionExecutionState: () => execution.state,
    awaitSessionExecutionState: async () => execution.state,
    retainSessionExecution: () => Object.assign(() => execution.release(), { ready: Promise.resolve() }),
  }),
}));

import type { PanelTab } from '../../src/renderer/client/composables';
import type { BrowserTabPayload } from '../../src/renderer/client/panel';
import { sessionShellStore, sessionViewsStore } from '../../src/renderer/client/stores';
import { useBrowserApprovals } from '../../src/renderer/composables/useBrowserApprovals';
import { useBrowserAutomation } from '../../src/renderer/composables/useBrowserAutomation';
import { useBrowserControl } from '../../src/renderer/composables/useBrowserControl';
import { useBrowserPageRequests } from '../../src/renderer/composables/useBrowserPageRequests';
import { browserPageDialogs } from '../../src/renderer/lib/browserPageDialogs';

let app: App | undefined;

function mountHook<T>(setup: () => T): T {
  let result!: T;
  app = createApp(defineComponent({ setup() { result = setup(); return () => h('div'); } }));
  app.mount(document.createElement('div'));
  return result;
}

function fakePanel(browserIds: string[]) {
  const panelTabs = shallowRef<PanelTab[]>(browserIds.map(id => ({ id: `tab-${id}`, type: 'browser', payload: { browserId: id } }) as PanelTab));
  const activeId = ref<string | null>(null);
  const patch = (id: string | null, controlled: unknown) => {
    panelTabs.value = panelTabs.value.map(tab => ({ ...tab, payload: { ...tab.payload as BrowserTabPayload, controlled: tab.id === id ? controlled : undefined } }) as PanelTab);
  };
  const panel = {
    panelTabs,
    panelVisible: ref(true),
    activeTab: { get value() { return panelTabs.value.find(tab => tab.id === activeId.value); } },
    browserPersistenceReady: Promise.resolve(),
    activateTab: vi.fn((id: string) => { activeId.value = id; }),
    withoutMotion: (run: () => void) => run(),
    browserTabOwner: (browserId: string) => {
      const tab = panelTabs.value.find(entry => (entry.payload as BrowserTabPayload).browserId === browserId);
      return tab === undefined ? undefined : { sessionId: 's1', tabId: tab.id };
    },
    sessionBrowserTabs: (sessionId: string) => (sessionId === 's1' ? panelTabs.value : []),
    addSessionBrowserTab: vi.fn((_sessionId: string, payload: BrowserTabPayload) => {
      const tab = { id: `tab-${payload.browserId}`, type: 'browser', payload } as PanelTab;
      panelTabs.value = [...panelTabs.value, tab];
      return tab;
    }),
    closeSessionBrowserTab: vi.fn(() => true),
    controlBrowserTab: vi.fn((_sessionId: string, id: string | null, turnId: string) => {
      patch(id, { status: 'running', turnId, leaseId: 'lease-1' });
      return true;
    }),
    releaseBrowserTab: vi.fn(() => false),
    releaseBrowserMainControl: vi.fn(() => { patch(null, undefined); }),
    releaseBrowserRun: vi.fn(),
    syncBrowserControls: vi.fn(),
    isBrowserSessionControlled: () => panelTabs.value.some(tab => (tab.payload as BrowserTabPayload).controlled !== undefined),
    controlledBrowserSessions: () => (panel.isBrowserSessionControlled() ? ['s1'] : []),
  };
  return panel;
}

function desktopBridge() {
  const responses: BrowserUiResponse[] = [];
  const handlers: {
    automation?: (request: BrowserUiRequest) => void;
    ownership?: (state: BrowserControlOwnership) => void;
    close?: (browserId: string) => void;
  } = {};
  const off = vi.fn();
  vi.stubGlobal('kimiDesktop', {
    onBrowserAutomationUiRequest: (cb: typeof handlers.automation) => { handlers.automation = cb; return off; },
    browserAutomationUiRespond: (response: BrowserUiResponse) => responses.push(response),
    browserSetControls: vi.fn(),
    onBrowserControlOwnership: (cb: typeof handlers.ownership) => { handlers.ownership = cb; return off; },
    onBrowserCloseRequested: (cb: typeof handlers.close) => { handlers.close = cb; return off; },
  });
  return { responses, handlers, off };
}

function mountControl(browserIds: string[]) {
  const panel = fakePanel(browserIds);
  const bridge = desktopBridge();
  const steps: string[] = [];
  const control = mountHook(() => {
    const hook = useBrowserControl(panel as never, key => key);
    useBrowserAutomation({
      panel: panel as never,
      isTakenOver: hook.isTakenOver,
      whenLayoutSettled: async () => { steps.push('settled'); },
      syncActiveBrowserBounds: () => { steps.push('bounds'); },
    });
    return hook;
  });
  let requestId = 0;
  const request = async (command: unknown) => {
    requestId += 1;
    bridge.handlers.automation!({ requestId, sessionId: 's1', mainTurnNumber: 0, command } as BrowserUiRequest);
    await vi.waitFor(() => expect(bridge.responses.some(entry => entry.requestId === requestId)).toBe(true));
    return bridge.responses.find(entry => entry.requestId === requestId)!;
  };
  return { panel, bridge, control, request, steps };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  execution.state = { status: 'running', turnId: 'turn-1' };
  execution.release.mockClear();
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  browserPageDialogs.value = [];
  vi.unstubAllGlobals();
});

describe('browser commands from the agent', () => {
  it('opens a tab under the control of the running turn and reports it', async () => {
    const { panel, request } = mountControl([]);
    const response = await request({ action: 'create_tab' });
    const tab = panel.panelTabs.value[0]!;
    expect(panel.controlBrowserTab).toHaveBeenCalledWith('s1', tab.id, 'turn-1', undefined);
    expect(response).toMatchObject({ ok: true, state: { controlledTabId: tab.id, controlledLeaseId: 'lease-1', turnId: 'turn-1', permissionMode: 'manual' } });
  });

  it('waits for the panel layout before it syncs the page bounds', async () => {
    const { panel, request, steps } = mountControl(['a', 'b']);
    expect(await request({ action: 'switch_tab', tabId: 'tab-a' })).toMatchObject({ ok: true, state: { activeTabId: 'tab-a' } });
    expect(panel.activateTab).toHaveBeenCalledWith('tab-a');
    expect(steps).toEqual(['settled', 'bounds']);
  });

  it('answers with the reason when a command cannot run', async () => {
    const { request } = mountControl(['a']);
    expect(await request({ action: 'activate_tab', tabId: 'gone' })).toMatchObject({ ok: false, error: 'Browser tab "gone" does not exist.' });
    expect(await request({ action: 'release_tab', tabId: 'tab-a', expectedLeaseId: 'old' })).toMatchObject({ ok: false, error: expect.stringContaining('control changed') });
    execution.state = { status: 'idle', turnId: null };
    expect(await request({ action: 'create_tab' })).toMatchObject({ ok: false, error: 'Browser control requires a running turn.' });
  });

  it('drops a cancelled command without answering it', async () => {
    const { bridge, panel, request } = mountControl(['a']);
    bridge.handlers.automation!({ requestId: 90, sessionId: 's1', mainTurnNumber: 0, command: { action: 'create_tab' } } as BrowserUiRequest);
    bridge.handlers.automation!({ requestId: 90, cancel: true } as BrowserUiRequest);
    await request({ action: 'get_state' });
    expect(bridge.responses.map(entry => entry.requestId)).toEqual([1]);
    expect(panel.addSessionBrowserTab).not.toHaveBeenCalled();
  });
});

describe('browser control', () => {
  it('refuses new control after the user takes over, until ownership changes again', async () => {
    const { panel, bridge, control, request } = mountControl(['a']);
    await request({ action: 'activate_tab', tabId: 'tab-a' });
    bridge.handlers.ownership!({ sessionIds: ['s1'], runs: [] } as unknown as BrowserControlOwnership);
    expect(panel.releaseBrowserMainControl).toHaveBeenCalledWith('s1');
    expect(control.isTakenOver('s1')).toBe(true);
    expect(await request({ action: 'activate_tab', tabId: 'tab-a' })).toMatchObject({ ok: false, error: expect.stringContaining('control changed') });
    bridge.handlers.ownership!({ sessionIds: [], runs: [] } as unknown as BrowserControlOwnership);
    expect(await request({ action: 'activate_tab', tabId: 'tab-a' })).toMatchObject({ ok: true });
  });

  it('keeps the session loaded while a page is controlled and marks control the user cannot see', async () => {
    const { panel, control, request } = mountControl(['a']);
    await request({ action: 'activate_tab', tabId: 'tab-a' });
    execution.release.mockClear();
    expect(control.browserOutOfView.value).toBe(false);
    panel.panelVisible.value = false;
    expect(control.browserOutOfView.value).toBe(true);
    panel.releaseBrowserMainControl();
    await nextTick();
    expect(execution.release).toHaveBeenCalledTimes(1);
  });

  it('stops listening when the window content goes away', () => {
    const { bridge } = mountControl(['a']);
    app!.unmount();
    app = undefined;
    expect(bridge.off).toHaveBeenCalledTimes(2);
  });
});

describe('browser approvals', () => {
  it('counts waiting approvals per session and opens the page that needs one', async () => {
    const panel = fakePanel(['a', 'b']);
    sessionShellStore().mainView = 'chat';
    const { revealApprovalTab } = mountHook(() => useBrowserApprovals(panel as never));
    browserPageDialogs.value = [{ browserId: 'b', kind: 'upload' }] as never;
    await nextTick();
    expect(sessionViewsStore().localApprovalCounts).toEqual({ s1: 1 });
    revealApprovalTab('other');
    expect(panel.activateTab).not.toHaveBeenCalled();
    revealApprovalTab('s1');
    expect(panel.activateTab).toHaveBeenCalledWith('tab-b');
    app!.unmount();
    app = undefined;
    expect(sessionViewsStore().localApprovalCounts).toEqual({});
  });
});

describe('requests from a browser page', () => {
  it('closes the tab that owns the page and ignores unknown pages', () => {
    const panel = fakePanel(['a']);
    const { handlers } = desktopBridge();
    mountHook(() => useBrowserPageRequests({ panel: () => panel as never, t: key => key, onOpenLinkError: vi.fn() }));
    handlers.close!('unknown');
    expect(panel.closeSessionBrowserTab).not.toHaveBeenCalled();
    handlers.close!('a');
    expect(panel.closeSessionBrowserTab).toHaveBeenCalledWith('s1', 'tab-a');
  });
});
