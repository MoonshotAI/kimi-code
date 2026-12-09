// @vitest-environment jsdom
import { createApp, h, nextTick, ref } from 'vue';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AppMarketCard } from '@moonshot-ai/app-core/api';
import type { DashboardTarget } from '@moonshot-ai/app-core/lib';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { deferred } from '@moonshot-ai/testkit/fixtures';

const api = vi.hoisted(() => ({ listMarketCards: vi.fn(), getMarketCard: vi.fn(), refreshMarketCard: vi.fn() }));
const mainView = ref('dashboard');
const dashboardTarget = ref<DashboardTarget>({ kind: 'overview' });
const projectRows = ref<{ id: string; name: string; hostId?: string }[]>([]);
const registeredProjects = ref<{ id: string; hostId?: string }[]>([]);
const available = ref(new Set<string>());
const client = {
  mainView, dashboardTarget,
  openDashboard: (...args: [] | [workspaceId: string, cardId: string]) => {
    dashboardTarget.value = args.length ? { kind: 'detail', workspaceId: args[0], cardId: args[1] } : { kind: 'overview' };
  },
};
vi.mock('../../../../packages/app-client/src/client/api', () => ({ getClientApi: () => api }));
vi.mock('@moonshot-ai/app-client/client', () => ({ useKimiWebClient: () => client }));
vi.mock('@moonshot-ai/app-client/stores', () => ({ workspacesStore: () => ({
  get visibleWorkspaceIds() { return available.value; },
  get workspacesView() { return projectRows.value; },
  get workspaces() { return registeredProjects.value; },
}) }));
vi.mock('@moonshot-ai/app-components', async () => ({
  WorkspaceDashboard: (await import('../../../../packages/app-components/src/market-cards/WorkspaceDashboard.vue')).default,
  MarketCardDetail: (await import('../../../../packages/app-components/src/market-cards/MarketCardDetail.vue')).default,
}));
vi.mock('../../../../packages/app-components/src/FilePreview.vue', () => ({ default: {} }));
import WorkspaceDashboardView from '../../src/renderer/components/WorkspaceDashboardView.vue';

beforeEach(() => {
  mainView.value = 'dashboard';
  client.openDashboard();
  projectRows.value = ['A', 'B'].map(id => ({ id, name: `Project ${id}` }));
  registeredProjects.value = projectRows.value;
  available.value = new Set(['A', 'B']);
  api.listMarketCards.mockReset();
  api.getMarketCard.mockReset();
  api.refreshMarketCard.mockReset();
});

function observeCards() {
  const observed = new Map<Element, IntersectionObserverCallback>();
  class Observer {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(element: Element) { observed.set(element, this.callback); }
    unobserve(element: Element) { observed.delete(element); }
    disconnect() { for (const [element, callback] of observed) if (callback === this.callback) observed.delete(element); }
  }
  vi.stubGlobal('IntersectionObserver', Observer);
  return (element: Element, isIntersecting = true) => {
    const bounds = element.getBoundingClientRect();
    const entry: IntersectionObserverEntry = {
      target: element,
      isIntersecting,
      boundingClientRect: bounds,
      intersectionRect: isIntersecting ? bounds : new DOMRect(),
      intersectionRatio: isIntersecting ? 1 : 0,
      rootBounds: null,
      time: 0,
    };
    observed.get(element)!([entry], {} as IntersectionObserver);
  };
}

async function settled() {
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

it('resumes polling after a failed status read followed by a successful detail read', async () => {
  vi.useFakeTimers();
  const setIntersecting = observeCards();
  const runningCard = { workspaceId: 'A', cardId: 'one', lastAttempt: { runId: 'run-one', state: 'running', requestedDate: '2026-12-08' } };
  api.listMarketCards.mockImplementation(async (id: string) => id === 'A' ? [runningCard] : []);
  api.getMarketCard.mockRejectedValueOnce(new Error('Temporary status failure'))
    .mockResolvedValueOnce(runningCard)
    .mockResolvedValue({ ...runningCard, lastAttempt: { ...runningCard.lastAttempt, state: 'error' } });
  const host = document.createElement('div');
  const app = createApp(WorkspaceDashboardView);
  app.use(createKimiI18n({ locale: 'en' }));
  try {
    app.mount(host);
    await settled();
    const row = host.querySelector('[data-workspace-id="A"][data-card-id="one"]')!;
    setIntersecting(row);
    await nextTick();
    await vi.advanceTimersByTimeAsync(3000);
    expect(row.textContent).toContain('Temporary status failure');
    await vi.advanceTimersByTimeAsync(9000);
    expect(api.getMarketCard).toHaveBeenCalledTimes(1);

    row.querySelector<HTMLButtonElement>('button')!.click();
    await settled();
    expect(api.getMarketCard).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.detail-content')).not.toBeNull();
    expect(host.textContent).not.toContain('Temporary status failure');

    await vi.advanceTimersByTimeAsync(3000);
    expect(api.getMarketCard).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(9000);
    expect(api.getMarketCard).toHaveBeenCalledTimes(3);
    expect(api.refreshMarketCard).not.toHaveBeenCalled();
  } finally {
    app.unmount();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('labels both projects, preserves overview scroll through detail, and polls only visible running cards by project', async () => {
  vi.useFakeTimers();
  const setIntersecting = observeCards();
  const rows = (workspaceId: string) => ['one', 'two'].map(cardId => ({ workspaceId, cardId,
    lastAttempt: { runId: cardId, state: 'running', requestedDate: '2026-12-08' } }));
  api.listMarketCards.mockImplementation(async (id: string) => rows(id));
  api.getMarketCard.mockImplementation(async (id: string, cardId: string) => rows(id).find(row => row.cardId === cardId));
  const host = document.createElement('div');
  const app = createApp(WorkspaceDashboardView);
  app.use(createKimiI18n({ locale: 'en' }));
  try {
    app.mount(host);
    await settled();
    const scroller = host.querySelector<HTMLElement>('.dashboard-scroll')!;
    const firstRow = host.querySelector('[data-workspace-id="A"][data-card-id="one"]')!;
    const secondProjectRow = host.querySelector('[data-workspace-id="B"][data-card-id="one"]')!;
    expect(host.querySelectorAll('article')).toHaveLength(4);
    expect(firstRow.textContent).toContain('Project A');
    expect(secondProjectRow.textContent).toContain('Project B');
    expect(firstRow.getAttribute('data-card-key')).not.toBe(secondProjectRow.getAttribute('data-card-key'));
    scroller.scrollTop = 135;
    setIntersecting(firstRow);
    await nextTick();
    await vi.advanceTimersByTimeAsync(2000);
    const edge = host.querySelector('[data-workspace-id="A"][data-card-id="two"]')!;
    setIntersecting(edge);
    await nextTick();
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.getMarketCard).toHaveBeenCalledTimes(1);
    expect(api.getMarketCard).toHaveBeenLastCalledWith('A', 'one', { signal: expect.any(AbortSignal) });
    expect(api.refreshMarketCard).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30 * 3000);
    setIntersecting(edge, false);
    await nextTick();
    await vi.advanceTimersByTimeAsync(35 * 3000);
    const readsOfFirst = () => api.getMarketCard.mock.calls.filter(([, id]) => id === 'one').length;
    expect(readsOfFirst()).toBe(60);
    expect(api.getMarketCard.mock.calls.some(([workspaceId]) => workspaceId === 'B')).toBe(false);
    expect(firstRow.querySelector('[role="alert"]')).not.toBeNull();
    firstRow.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    await settled();
    const beforePolling = readsOfFirst();
    await vi.advanceTimersByTimeAsync(3000);
    expect(readsOfFirst()).toBe(beforePolling + 1);
    secondProjectRow.querySelector<HTMLButtonElement>('button')!.click();
    await settled();
    expect(dashboardTarget.value).toEqual({ kind: 'detail', workspaceId: 'B', cardId: 'one' });
    expect(host.querySelector('.detail-content')?.textContent).toContain('Project B');
    expect(api.getMarketCard).toHaveBeenLastCalledWith('B', 'one', { signal: expect.any(AbortSignal) });
    scroller.scrollTop = 0;
    host.querySelector<HTMLButtonElement>('.detail-content > button')!.click();
    await settled();
    expect(dashboardTarget.value).toEqual({ kind: 'overview' });
    expect(scroller.scrollTop).toBe(135);
    api.getMarketCard.mockRejectedValueOnce(new Error('Example read failure'));
    client.openDashboard('A', 'unknown');
    await settled();
    expect(host.querySelector('.dashboard-scroll:last-child')?.textContent).toContain('Example read failure');
    api.getMarketCard.mockResolvedValueOnce({ workspaceId: 'A', cardId: 'unknown' });
    const retry = [...host.querySelectorAll<HTMLButtonElement>('.detail-fallback button')].find(button => button.textContent?.trim() === 'Retry');
    retry!.click();
    await settled();
    expect(host.querySelector('.detail-content')).not.toBeNull();
    expect(host.textContent).not.toContain('Example read failure');
    mainView.value = 'chat';
    await settled();
    const count = api.getMarketCard.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(api.getMarketCard).toHaveBeenCalledTimes(count);
  } finally {
    app.unmount();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('keeps working projects visible when another project fails or disconnects', async () => {
  api.listMarketCards.mockImplementation(async (id: string) => {
    if (id === 'B') throw new Error('Example failure');
    return [{ workspaceId: id, cardId: 'one' }];
  });
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const host = document.createElement('div');
  const app = createApp(WorkspaceDashboardView);
  app.use(createKimiI18n({ locale: 'en' }));
  try {
    app.mount(host);
    await Promise.resolve();
    await nextTick();
    expect(host.querySelector('article')?.textContent).toContain('Project A');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Example failure');
    expect(api.listMarketCards.mock.calls.map(([id]) => id)).toEqual(['A', 'B']);
    host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    await Promise.resolve();
    await nextTick();
    expect(api.listMarketCards.mock.calls.map(([id]) => id)).toEqual(['A', 'B', 'B']);
    available.value = new Set(['A']);
    await nextTick();
    expect(host.querySelector('article')?.textContent).toContain('Project A');
    expect(host.querySelector('[role="alert"] button')).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Project B is unavailable.');
    expect(host.textContent).not.toContain('Example failure');
    projectRows.value = [];
    await nextTick();
    expect(host.querySelectorAll('article')).toHaveLength(0);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('h1')).not.toBeNull();
    expect(host.textContent).toContain('No market cards yet.');
  } finally {
    app.unmount();
    vi.unstubAllGlobals();
  }
});

it.each([
  { entry: 'opening the overview', returnsFromDetail: false, scrollAfterReturn: undefined, expected: 135 },
  { entry: 'returning from detail and scrolling again', returnsFromDetail: true, scrollAfterReturn: 212, expected: 212 },
  { entry: 'returning from detail without scrolling again', returnsFromDetail: true, scrollAfterReturn: undefined, expected: 135 },
])('keeps the intended scroll position after a slow project finishes when $entry', async ({ returnsFromDetail, scrollAfterReturn, expected }) => {
  observeCards();
  const slow = deferred<AppMarketCard[]>();
  const rows = Array.from({ length: 100 }, (_, i) => ({ workspaceId: 'A', cardId: String(i) }));
  api.listMarketCards.mockImplementation((id: string) => id === 'B' ? slow.promise : Promise.resolve(rows));
  api.getMarketCard.mockResolvedValue(rows[0]);
  const app = createApp(WorkspaceDashboardView);
  app.use(createKimiI18n({ locale: 'en' }));
  const host = document.createElement('div');
  try {
    app.mount(host);
    await settled();
    expect(host.querySelectorAll('article')).toHaveLength(100);
    const scroller = host.querySelector<HTMLElement>('.dashboard-scroll')!;
    scroller.scrollTop = 135;
    scroller.dispatchEvent(new Event('scroll'));
    if (returnsFromDetail) {
      host.querySelector<HTMLButtonElement>('article button')!.click();
      await settled();
      scroller.scrollTop = 0;
      host.querySelector<HTMLButtonElement>('.detail-content > button')!.click();
      await settled();
      if (scrollAfterReturn !== undefined) {
        scroller.scrollTop = scrollAfterReturn;
        scroller.dispatchEvent(new Event('scroll'));
      }
    }
    slow.resolve([]);
    await settled();
    expect(scroller.scrollTop).toBe(expected);
  } finally {
    app.unmount();
    vi.unstubAllGlobals();
  }
});

it.each([
  { action: 'resuming the same project', removeProject: false, expectedCount: 60 },
  { action: 'removing and relisting the project', removeProject: true, expectedCount: 61 },
])('applies the matching poll budget after $action', async ({ removeProject, expectedCount }) => {
  vi.useFakeTimers();
  const setIntersecting = observeCards();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const running = { workspaceId: 'A', cardId: 'one', lastAttempt: { runId: 'run', state: 'running', requestedDate: '2026-12-08' } };
  api.listMarketCards.mockImplementation(async (id: string) => id === 'A' ? [running] : []);
  api.getMarketCard.mockResolvedValue(running);
  const host = document.createElement('div');
  const app = createApp(WorkspaceDashboardView);
  app.use(createKimiI18n({ locale: 'en' }));
  async function showCard() {
    const card = host.querySelector('article')!;
    setIntersecting(card);
    await nextTick();
    return card;
  }
  async function setHidden(value: boolean) {
    hidden.mockReturnValue(value);
    document.dispatchEvent(new Event('visibilitychange'));
    await settled();
  }
  try {
    app.mount(host);
    await settled();
    await showCard();
    await vi.advanceTimersByTimeAsync(59 * 3000);
    expect(api.getMarketCard).toHaveBeenCalledTimes(59);
    await setHidden(true);
    await vi.advanceTimersByTimeAsync(2 * 3000);
    expect(api.getMarketCard).toHaveBeenCalledTimes(59);
    if (removeProject) {
      const projects = projectRows.value;
      projectRows.value = projects.filter(project => project.id !== 'A');
      registeredProjects.value = projectRows.value;
      await nextTick();
      projectRows.value = projects;
      registeredProjects.value = projects;
    }
    await setHidden(false);
    const refreshed = await showCard();
    await vi.advanceTimersByTimeAsync(2 * 3000);
    expect(api.getMarketCard).toHaveBeenCalledTimes(expectedCount);
    expect(refreshed.querySelector('[role="alert"]')?.textContent?.includes('Status checks paused.') ?? false).toBe(!removeProject);
    if (!removeProject) {
      refreshed.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
      await settled();
      await vi.advanceTimersByTimeAsync(3000);
    }
    expect(api.getMarketCard).toHaveBeenCalledTimes(removeProject ? expectedCount : expectedCount + 2);
    expect(refreshed.querySelector('[role="alert"]')).toBeNull();
  } finally {
    app.unmount();
    hidden.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});


it('opens current-project cards and their details beside the chat without changing the global dashboard', async () => {
  observeCards();
  mainView.value = 'chat';
  const project = ref<{ workspaceId: string | null; cardId?: string }>({ workspaceId: 'A' });
  const rows = (workspaceId: string) => [{ workspaceId, cardId: 'one' }];
  api.listMarketCards.mockImplementation(async (id: string) => rows(id));
  api.getMarketCard.mockImplementation(async (id: string) => rows(id)[0]);
  api.refreshMarketCard.mockImplementation(async (id: string) => ({ card: rows(id)[0] }));
  const app = createApp({ setup: () => () => h(WorkspaceDashboardView, { project: project.value, onSelectCard: cardId => { project.value = { workspaceId: project.value.workspaceId, ...(cardId ? { cardId } : {}) }; } }) });
  app.use(createKimiI18n({ locale: 'en' }));
  const host = document.createElement('div');
  try {
    app.mount(host);
    await settled();
    expect(api.listMarketCards.mock.calls.map(([id]) => id)).toEqual(['A']);
    expect(host.querySelector('article')?.textContent).toContain('Project A');
    expect(host.textContent).not.toContain('Project B');
    expect(host.querySelector('.dashboard-panel')).not.toBeNull();
    expect(host.querySelector('.conversation-top-drag')).toBeNull();
    const scroller = host.querySelector<HTMLElement>('.dashboard-scroll')!;
    scroller.scrollTop = 135;
    host.querySelector<HTMLButtonElement>('article .card-body')!.click();
    await settled();
    expect(host.querySelector('.detail-content')?.textContent).toContain('Project A');
    const refresh = [...host.querySelectorAll<HTMLButtonElement>('.detail .actions button')].find(button => button.textContent === 'Refresh');
    refresh!.click();
    await settled();
    expect(api.refreshMarketCard).toHaveBeenCalledWith('A', 'one', expect.any(Object), { signal: expect.any(AbortSignal) });
    expect(mainView.value).toBe('chat');
    expect(dashboardTarget.value).toEqual({ kind: 'overview' });
    host.querySelector<HTMLButtonElement>('.detail-content > button')!.click();
    await settled();
    expect(scroller.scrollTop).toBe(135);
    host.querySelector<HTMLButtonElement>('article .card-body')!.click();
    await settled();
    project.value = { workspaceId: 'B' };
    await settled();
    expect(host.querySelector('.detail-content')).toBeNull();
    expect(host.querySelector('article')?.textContent).toContain('Project B');
    expect(host.textContent).not.toContain('Project A');
    expect(scroller.scrollTop).toBe(0);
    project.value = { workspaceId: null };
    await settled();
    expect(host.querySelector('article')).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Workspace unavailable');
    expect(api.listMarketCards.mock.calls.map(([id]) => id)).toEqual(['A', 'B']);
    project.value = { workspaceId: 'missing' };
    await settled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Workspace unavailable');
    expect(api.listMarketCards.mock.calls.map(([id]) => id)).toEqual(['A', 'B']);
  } finally {
    app.unmount();
    vi.unstubAllGlobals();
  }
});

it('cancels project-panel reads on project changes and does not poll behind the global dashboard', async () => {
  vi.useFakeTimers();
  observeCards();
  mainView.value = 'chat';
  const project = ref<{ workspaceId: string | null; cardId?: string }>({ workspaceId: 'A' });
  const pending = deferred<AppMarketCard>();
  const running = (workspaceId: string) => ({ workspaceId, cardId: 'one', lastAttempt: { runId: 'run', idempotencyKey: 'query', startedAt: '2026-12-09T00:00:00Z', queryParameters: {}, state: 'running' as const, requestedDate: '2026-12-08' } });
  api.listMarketCards.mockImplementation(async (id: string) => [running(id)]);
  api.getMarketCard.mockImplementation((id: string) => id === 'A' ? pending.promise : Promise.resolve(running(id)));
  const app = createApp({ setup: () => () => h(WorkspaceDashboardView, { project: project.value, onSelectCard: cardId => { project.value = { workspaceId: project.value.workspaceId, ...(cardId ? { cardId } : {}) }; } }) });
  app.use(createKimiI18n({ locale: 'en' }));
  const host = document.createElement('div');
  try {
    app.mount(host);
    await settled();
    host.querySelector<HTMLButtonElement>('article .card-body')!.click();
    await settled();
    const signal = api.getMarketCard.mock.calls[0]![2].signal as AbortSignal;
    project.value = { workspaceId: 'B' };
    await settled();
    expect(signal.aborted).toBe(true);
    pending.resolve(running('A'));
    await settled();
    expect(host.textContent).not.toContain('Project A');
    host.querySelector<HTMLButtonElement>('article .card-body')!.click();
    await settled();
    expect(host.querySelector('.detail-content')?.textContent).toContain('Project B');
    const count = api.getMarketCard.mock.calls.length;
    mainView.value = 'dashboard';
    await settled();
    await vi.advanceTimersByTimeAsync(6000);
    expect(api.getMarketCard).toHaveBeenCalledTimes(count);
    mainView.value = 'chat';
    await settled();
    expect(host.querySelector('.detail-content')?.textContent).toContain('Project B');
    available.value = new Set(['A']);
    await settled();
    expect(host.querySelector('.detail-content')).toBeNull();
    expect(host.querySelector('.detail-fallback [role="alert"]')?.textContent).toContain('Project B is unavailable.');
  } finally {
    app.unmount();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});


it('follows controlled artifact targets and can reopen the same card after returning to the project list', async () => {
  observeCards();
  mainView.value = 'chat';
  const project = ref<{ workspaceId: string; cardId?: string }>({ workspaceId: 'A', cardId: 'one' });
  const rows = ['one', 'two'].map(cardId => ({ workspaceId: 'A', cardId }));
  api.listMarketCards.mockResolvedValue(rows);
  api.getMarketCard.mockImplementation(async (_workspaceId: string, cardId: string) => rows.find(row => row.cardId === cardId));
  const app = createApp({ setup: () => () => h(WorkspaceDashboardView, {
    project: project.value,
    onSelectCard: cardId => { project.value = { workspaceId: 'A', ...(cardId ? { cardId } : {}) }; },
  }) });
  app.use(createKimiI18n({ locale: 'en' }));
  const host = document.createElement('div');
  try {
    app.mount(host);
    await settled();
    expect(host.querySelector('.detail .facts header strong')?.textContent).toBe('one');
    project.value = { workspaceId: 'A', cardId: 'two' };
    await settled();
    expect(host.querySelector('.detail .facts header strong')?.textContent).toBe('two');
    host.querySelector<HTMLButtonElement>('.detail-content > button')!.click();
    await settled();
    expect(project.value).toEqual({ workspaceId: 'A' });
    expect(host.querySelector('.detail')).toBeNull();
    project.value = { workspaceId: 'A', cardId: 'two' };
    await settled();
    expect(host.querySelector('.detail .facts header strong')?.textContent).toBe('two');
    expect(mainView.value).toBe('chat');
    expect(dashboardTarget.value).toEqual({ kind: 'overview' });
  } finally {
    app.unmount();
    vi.unstubAllGlobals();
  }
});
