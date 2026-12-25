// @vitest-environment jsdom
import { createApp, defineComponent, h, inject, nextTick, ref, type App } from 'vue';
import { createI18n } from 'vue-i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { destroyPanelSessionSnapshot, setConversationHooks, useConversations, useMainConversation, usePanelTabs } from '../../src/renderer/client/composables';
import type { BrowserTabPayload } from '../../src/renderer/client/panel';
import { agentStatesStore, connectionStore } from '../../src/renderer/client/stores';
import type { ConversationTurn } from '../../src/renderer/core/conversation';
import browserEn from '../../src/renderer/i18n/locales/en/browser';
import BrowserThreadBar from '../../src/renderer/components/browser/BrowserThreadBar.vue';
import { BrowserPageControlKey } from '../../src/renderer/components/browser/pageControl';
import { useBrowserAutomation } from '../../src/renderer/components/browser/useBrowserAutomation';
import { createThreadBrowserReporter, reportedPageUrl } from '../../src/renderer/components/browser/threadBrowserReports';
import { BrowserControlOwnershipState } from '../../src/main/browser/browser-control-ownership';
import { isBrowserControlConfig, isBrowserControlOwnership, type BrowserAgentActivity, type BrowserControlConfig, type BrowserControlOwnership } from '../../src/shared/browser-control';
import { isBrowserUiRequest, isBrowserUiResponse, type BrowserUiCommand, type BrowserUiRequest, type BrowserUiResponse } from '../../src/shared/browser-automation-ui';
import { projectActions } from '../../src/renderer/client/composables/projectActions';

const sessionId = 'project-session';
const agents = ['main', 't1', 't2'];

function turn(agentId: string, number: number, status: 'running' | 'ended'): ConversationTurn {
  return {
    turn_id: `kap-${agentId}-${number}`, turn_number: number, ordinal: number, kind: 'agent', status,
    started_at: '2026-12-24T08:00:00.000Z', items: [], steps: [],
  };
}

function pool(agentId: string) {
  const { mainConversations, auxiliaryConversations } = useConversations();
  return agentId === 'main' ? mainConversations : auxiliaryConversations;
}

function setThreads(ids: string[]): void {
  projectActions().setSessionThreads(sessionId, ids.map(id => ({
    id, title: `Thread ${id}`, brief: '', status: 'working', createdAt: '', updatedAt: '',
  })) as never);
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick();
  await vi.advanceTimersByTimeAsync(60);
  for (let i = 0; i < 6; i++) await nextTick();
}

function setup() {
  const ownership = new BrowserControlOwnershipState();
  let emitOwnership: (state: BrowserControlOwnership) => void = () => {};
  let emitRequest: (request: BrowserUiRequest) => void = () => {};
  let emitActivity: (activity: BrowserAgentActivity) => void = () => {};
  const responses = new Map<number, (response: BrowserUiResponse) => void>();
  const publish = (): void => {
    const state = ownership.snapshot();
    expect(isBrowserControlOwnership(state)).toBe(true);
    emitOwnership(state);
  };
  const closed: string[] = [];
  const known: Record<string, unknown> = {
    browserSetControls(config: BrowserControlConfig) {
      expect(isBrowserControlConfig(config)).toBe(true);
      ownership.sync(config.controls);
      publish();
    },
    onBrowserControlOwnership: (cb: typeof emitOwnership) => { emitOwnership = cb; return () => {}; },
    onBrowserAutomationUiRequest: (cb: typeof emitRequest) => { emitRequest = cb; return () => {}; },
    browserAutomationUiRespond(response: BrowserUiResponse) {
      expect(isBrowserUiResponse(response)).toBe(true);
      responses.get(response.requestId)?.(response);
    },
    onBrowserAgentActivity: (cb: typeof emitActivity) => { emitActivity = cb; return () => {}; },
    browserTakeOver: async (id: string) => { ownership.takeOver(id); publish(); },
    browserHandBack: async (id: string) => { ownership.handBack(id); publish(); },
    getBrowserState: async () => ({ url: 'http://localhost:3000/checkout?token=secret' }),
    onBrowserState: () => () => {},
  };
  const kimiDesktop = new Proxy(known, { get: (target, name: string) => target[name] ?? vi.fn(() => () => {}) });
  vi.stubGlobal('kimiDesktop', kimiDesktop);
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as never;

  const main = useMainConversation();
  const { mainConversations, auxiliaryConversations } = useConversations();
  const client = {
    activeSessionId: ref<string | null>(sessionId), sessions: ref([{ id: sessionId, cwd: '/repo' }]),
    turns: ref([]), activeAppTasks: ref([]), auxiliaryConversations, closeSideChat: vi.fn(), sideChatTargetsOfSession: () => [], getDraftPromotion: () => null,
    getSessionExecutionState: main.sessionExecutionState, awaitSessionExecutionState: main.awaitSessionExecutionState,
    retainSessionExecution: (id: string) => Object.assign(() => {}, { ready: mainConversations.whenLoaded(mainConversations.activate(id, 'main')) }),
  };
  let panel!: ReturnType<typeof usePanelTabs>;
  const opened = vi.fn();
  const Bars = defineComponent({
    setup() {
      const controls = inject(BrowserPageControlKey)!;
      return () => panel.sessionBrowserTabs(sessionId).map((tab) => {
        const { browserId } = tab.payload as BrowserTabPayload;
        const state = controls.stateOf(browserId);
        return state === null ? null : h(BrowserThreadBar, {
          key: tab.id, 'data-tab': tab.id, controller: state, control: state.control, activity: state.activity, refusals: state.refusals, canOpenThread: true,
          onTakeOver: () => controls.takeOver(browserId), onHandBack: () => controls.handBack(browserId), onOpenThread: () => controls.openThread?.(browserId),
        });
      });
    },
  });
  const app: App = createApp(defineComponent({
    setup() {
      panel = usePanelTabs({
        client: client as never, sideWidth: ref(280), t: (key: string) => key,
        onTabRemoved: (tab) => {
          const { browserId } = tab.payload as BrowserTabPayload;
          closed.push(browserId);
          ownership.takeOver(browserId, false);
          publish();
        },
      });
      useBrowserAutomation({
        client: client as never, panel, whenLayoutSettled: async () => {}, syncActiveBrowserBounds: () => {}, openThread: opened,
        t: (key, params) => i18n.global.t(key, params ?? {}),
      });
      return () => h(Bars);
    },
  }));
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { browser: browserEn } } });
  app.use(i18n);
  const host = document.createElement('div');
  document.body.append(host);
  app.mount(host);

  let requestId = 0;
  const running = new Map(agents.map(id => [id, 1]));
  async function request(agentId: string | undefined, command: BrowserUiCommand): Promise<BrowserUiResponse> {
    const id = ++requestId;
    const message = { requestId: id, sessionId, ...(agentId === undefined ? {} : { agentId }), mainTurnNumber: running.get(agentId ?? 'main')!, command };
    expect(isBrowserUiRequest(message)).toBe(true);
    const response = new Promise<BrowserUiResponse>((resolve) => { responses.set(id, resolve); });
    emitRequest(message as BrowserUiRequest);
    await flush();
    return response;
  }
  return {
    ownership, panel, host, closed, opened, app, request,
    activity: async (event: BrowserAgentActivity) => { emitActivity(event); await flush(); },
    create: async (agentId: string) => {
      const response = await request(agentId, { action: 'create_tab' });
      expect(response).toMatchObject({ ok: true });
      return response.state!.controlledTabId!;
    },
    async startTurn(agentId: string, number: number) {
      running.set(agentId, number);
      if (ownership.observeTurn(sessionId, number, agentId)) publish();
      pool(agentId).handleFrame(sessionId, agentId, { type: 'turn.started', turn: turn(agentId, number, 'running') });
      await flush();
    },
    async endTurn(agentId: string, number: number) {
      pool(agentId).handleFrame(sessionId, agentId, { type: 'turn.ended', turn: turn(agentId, number, 'ended') });
      await flush();
    },
    controlled: () => panel.sessionBrowserTabs(sessionId).flatMap((tab) => {
      const payload = tab.payload as BrowserTabPayload;
      return payload.controlled === undefined ? [] : [payload.agentId];
    }),
    browserId: (tabId: string) => (panel.sessionBrowserTabs(sessionId).find(tab => tab.id === tabId)!.payload as BrowserTabPayload).browserId,
    bar: (tabId: string) => host.querySelector<HTMLElement>(`[data-tab="${tabId}"]`),
    click: async (tabId: string) => { host.querySelector<HTMLElement>(`[data-tab="${tabId}"] .thread-bar-action`)!.click(); await flush(); },
  };
}

let ui: ReturnType<typeof setup>;

beforeEach(async () => {
  vi.useFakeTimers();
  setConversationHooks({ connection: () => null });
  connectionStore().markConnected();
  setThreads(['t1', 't2']);
  for (const id of agents) {
    pool(id).activate(sessionId, id);
    pool(id).handleFrame(sessionId, id, { type: 'turns', turns: [turn(id, 1, 'running')], has_more: false });
  }
  ui = setup();
  for (const id of agents) ui.ownership.observeTurn(sessionId, 1, id);
  await flush();
});

afterEach(() => {
  ui.app.unmount();
  destroyPanelSessionSnapshot(sessionId);
  ui.host.remove();
  const { mainConversations, auxiliaryConversations } = useConversations();
  mainConversations.forget(sessionId);
  auxiliaryConversations.forget(sessionId);
  agentStatesStore().$resetSession(sessionId);
  connectionStore().markDisconnected();
  setConversationHooks(null);
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('several agents of one project use the browser', () => {
  it('gives the coordinator and two threads a page each and names who uses it', async () => {
    const [main, first, second] = [await ui.create('main'), await ui.create('t1'), await ui.create('t2')];
    expect(ui.controlled()).toEqual(agents);
    expect(ui.bar(main)?.textContent).toContain('Coordinatoris using this page');
    expect(ui.bar(first)?.textContent).toContain('Thread t1is using this page');
    const state = (await ui.request('t1', { action: 'get_state' })).state!;
    expect(state.controlledTabId).toBe(first);
    expect(state.tabs.map(tab => tab.tabId)).toEqual([first]);
    expect(await ui.request('t1', { action: 'activate_tab', tabId: second })).toMatchObject({ ok: false });
    expect(ui.controlled()).toEqual(agents);
  });

  it('takes over one page, keeps it through other turns, and hands it back to the same thread', async () => {
    const [, first, second] = [await ui.create('main'), await ui.create('t1'), await ui.create('t2')];
    await ui.click(first);
    expect(ui.bar(first)?.textContent).toContain('You are in control.');
    expect(ui.bar(first)?.textContent).toContain('Thread t1is waiting');
    expect(ui.bar(second)?.textContent).toContain('is using this page');
    const wait = ui.ownership.waitForHandBack(sessionId, undefined, 't1', new AbortController().signal);

    await ui.endTurn('t2', 1);
    await ui.startTurn('t2', 2);
    await ui.endTurn('main', 1);
    await ui.startTurn('main', 2);
    expect(ui.controlled()).toEqual(['t1']);
    expect(ui.ownership.isHeld(ui.browserId(first))).toBe(true);

    await ui.click(first);
    await expect(wait).resolves.toBe('handed_back');
    expect(ui.bar(first)?.textContent).toContain('is using this page');
    expect((await ui.request('t1', { action: 'get_state' })).state?.controlledTabId).toBe(first);
  });

  it('keeps the user in control while the connection is lost', async () => {
    const first = await ui.create('t1');
    await ui.click(first);
    connectionStore().markDisconnected();
    await flush();
    expect(ui.ownership.isHeld(ui.browserId(first))).toBe(true);
    connectionStore().markConnected();
    await flush();
    expect(ui.bar(first)?.textContent).toContain('You are in control.');
  });

  for (const [what, end] of [
    ['its turn ends', () => ui.endTurn('t1', 1)],
    ['it is deleted', async () => { setThreads(['t2']); await flush(); }],
  ] as const) {
    it(`frees the page of a waiting thread when ${what}`, async () => {
      const first = await ui.create('t1');
      await ui.create('t2');
      await ui.click(first);
      const wait = ui.ownership.waitForHandBack(sessionId, undefined, 't1', new AbortController().signal);
      await end();
      await expect(wait).resolves.toBe('released');
      expect(ui.controlled()).toEqual(['t2']);
      expect(ui.bar(first)).toBeNull();
      expect(ui.panel.sessionBrowserTabs(sessionId)).toHaveLength(2);
    });
  }

  it('stops only the thread whose page the user closes, until its next turn', async () => {
    const [first, second] = [await ui.create('t1'), await ui.create('t2')];
    ui.panel.closeSessionBrowserTab(sessionId, first);
    await flush();
    expect(ui.closed).toHaveLength(1);
    expect(await ui.request('t1', { action: 'create_tab' })).toMatchObject({ ok: false });
    expect((await ui.request('t2', { action: 'get_state' })).state?.controlledTabId).toBe(second);
    await ui.endTurn('t1', 1);
    await ui.startTurn('t1', 2);
    await ui.create('t1');
    expect(ui.controlled().toSorted()).toEqual(['t1', 't2']);
  });

  it('tells the thread list who controls the page, and clears it when the tab closes', async () => {
    const report = vi.spyOn(projectActions(), 'setThreadBrowser').mockResolvedValue({} as never);
    const settle = async () => { await vi.advanceTimersByTimeAsync(500); await flush(); };
    const first = await ui.create('t1');
    const page = { browserId: ui.browserId(first), url: 'http://localhost:3000/checkout' };
    await settle();
    expect(report).toHaveBeenLastCalledWith(sessionId, 't1', { ...page, control: 'thread' });
    await ui.click(first);
    await settle();
    expect(report).toHaveBeenLastCalledWith(sessionId, 't1', { ...page, control: 'user' });
    ui.panel.closeSessionBrowserTab(sessionId, first);
    await flush();
    await settle();
    expect(report).toHaveBeenLastCalledWith(sessionId, 't1', null);
    expect(report).toHaveBeenCalledTimes(3);
    report.mockRestore();
  });

  it('shows what the thread is doing and opens the thread from its name', async () => {
    const first = await ui.create('t1');
    const browserId = ui.browserId(first);
    await ui.activity({ browserId, activity: 'clicking', target: 'Apply' });
    expect(ui.bar(first)?.querySelector('.thread-bar-activity')?.textContent).toContain('Clicking');
    expect(ui.bar(first)?.querySelector('.thread-bar-activity')?.textContent).toContain('Apply');
    await ui.activity({ browserId, activity: null });
    await vi.advanceTimersByTimeAsync(1000);
    await flush();
    expect(ui.bar(first)?.querySelector('.thread-bar-activity')?.textContent).toBe('');
    ui.bar(first)!.querySelector<HTMLElement>('button.thread-bar-name')!.click();
    expect(ui.opened).toHaveBeenCalledWith(sessionId, 't1');
  });
});

it('shows no bar and reports no agent for a page of an ordinary session', async () => {
  const response = await ui.request(undefined, { action: 'create_tab' });
  const tabId = response.state!.controlledTabId!;
  expect(ui.panel.sessionBrowserTabs(sessionId)[0]!.payload).not.toHaveProperty('agentId');
  expect(ui.bar(tabId)).toBeNull();
  ui.ownership.takeOver(ui.browserId(tabId));
  expect(ui.ownership.snapshot()).toEqual({ sessionIds: [sessionId], runs: [], browserIds: [ui.browserId(tabId)] });
});

describe('reports for the thread list', () => {
  const page = { sessionId, threadId: 't1', browserId: 'page', control: 'thread' as const };

  it('waits half a second, sends the latest state once, and clears it when the page is gone', async () => {
    const send = vi.fn(async () => {});
    const reporter = createThreadBrowserReporter(send);
    reporter.update([page], []);
    reporter.update([{ ...page, control: 'user' }], []);
    await vi.advanceTimersByTimeAsync(499);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(send.mock.calls).toEqual([[sessionId, 't1', { browserId: 'page', control: 'user' }]]);
    reporter.update([{ ...page, control: 'user' }], []);
    reporter.update([], []);
    await vi.advanceTimersByTimeAsync(500);
    expect(send.mock.calls).toHaveLength(2);
    expect(send).toHaveBeenLastCalledWith(sessionId, 't1', null);
  });

  it('clears a state left over from before a restart, once', async () => {
    const send = vi.fn(async () => {});
    const reporter = createThreadBrowserReporter(send);
    const left = [{ sessionId, threadId: 't2', browserId: 'old' }];
    reporter.update([], left);
    await vi.advanceTimersByTimeAsync(500);
    reporter.update([], left);
    await vi.advanceTimersByTimeAsync(500);
    expect(send.mock.calls).toEqual([[sessionId, 't2', null]]);
  });

  it('leaves out the query, which may hold secrets, and pages that are not on the web', () => {
    expect(reportedPageUrl('http://localhost:3000/checkout?token=secret#x')).toBe('http://localhost:3000/checkout');
    expect(reportedPageUrl('file:///Users/me/a.html')).toBeUndefined();
    expect(reportedPageUrl('')).toBeUndefined();
  });
});
