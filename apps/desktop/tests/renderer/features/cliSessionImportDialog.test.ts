// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

import type {
  AppImportableSession,
  AppImportableSessionGroup,
  AppSession,
  AppVisibilityClientKind,
  AppWorkspace,
  ListSessionsInput,
} from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi, startKimiClient } from '../../../src/renderer/client/client';
import { cliSessionImportStore, sessionsStore, workspacesStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { deferred } from '@moonshot-ai/testkit/fixtures';

const { selectSession, toastSpy } = vi.hoisted(() => ({
  selectSession: vi.fn(async () => {}),
  toastSpy: vi.fn(),
}));

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables')>()),
    useSessionSelection: () => ({ selectSession }),
  };
});
vi.mock('../../../src/renderer/client/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/client/client')>()),
  toast: toastSpy,
}));

import CliSessionImportDialog, {
  type CliSessionImportDialogTrack,
} from '../../../src/renderer/features/dialogs/CliSessionImportDialog.vue';

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function candidate(id: string, title: string, cwd: string, mins: number): AppImportableSession {
  return {
    id,
    title,
    workspaceId: `wd_${id}`,
    cwd,
    updatedAt: minutesAgo(mins),
    archived: false,
  };
}

function appSessionOf(item: AppImportableSession): AppSession {
  return {
    id: item.id,
    title: item.title ?? '',
    createdAt: item.updatedAt,
    updatedAt: item.updatedAt,
    busy: false,
    mainTurnActive: false,
    pendingInteraction: 'none',
    archived: item.archived,
    cwd: item.cwd,
    model: 'testkit-model',
    messageCount: 1,
    workspaceId: item.workspaceId,
    visibility: ['desktop', 'cli'],
  };
}

function groupOf(cwd: string, items: AppImportableSession[], total = items.length): AppImportableSessionGroup {
  return { key: cwd, cwd, workspaceId: items[0]!.workspaceId, total, items };
}

function groupByCwd(items: readonly AppImportableSession[]): AppImportableSessionGroup[] {
  const sorted = items.toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const byDir = new Map<string, AppImportableSession[]>();
  for (const item of sorted) {
    const list = byDir.get(item.cwd!) ?? [];
    list.push(item);
    byDir.set(item.cwd!, list);
  }
  return [...byDir.entries()].map(([cwd, list]) => groupOf(cwd, list));
}

describe('CliSessionImportDialog', () => {
  let app: App | undefined;
  let host: HTMLElement | undefined;
  let stopClient: () => void;
  const store = cliSessionImportStore();

  beforeEach(() => {
    vi.stubGlobal('kimiDesktop', {});
    store.reset();
    sessionsStore().setSessions([]);
    workspacesStore().clearWorkspaces();
    selectSession.mockClear();
    stopClient = startKimiClient();
  });

  afterEach(() => {
    stopClient();
    store.reset();
    app?.unmount();
    app = undefined;
    host?.remove();
    host = undefined;
    document.body.innerHTML = '';
    resetClientApi();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function mountDialog(
    items: AppImportableSession[],
    overrides: Parameters<typeof createFakeKimiWebApi>[0] = {},
  ) {
    const listImportableSessions = vi.fn(
      async (options?: { q?: string; sessionId?: string; cursor?: string; limit?: number }) => {
        let matched = items;
        if (options?.sessionId !== undefined) {
          matched = items.filter((item) => item.id === options.sessionId);
        } else if (options?.q !== undefined) {
          const q = options.q.toLowerCase();
          matched = items.filter(
            (item) =>
              item.title?.toLowerCase().includes(q) === true ||
              item.cwd?.toLowerCase().includes(q) === true ||
              item.id.toLowerCase().includes(q),
          );
        }
        return { total: matched.length, groups: groupByCwd(matched) };
      },
    );
    const imported = new Set<string>();
    const importSessions = vi.fn(async (ids: string[], _target: AppVisibilityClientKind) => {
      for (const id of ids) imported.add(id);
      return {
        results: ids.map((id) => ({ id, ok: true as const })),
        succeeded: ids.length,
        failed: 0,
      };
    });
    const listSessions = vi.fn(async (input?: ListSessionsInput) => {
      const listed = items
        .filter((item) => imported.has(item.id) && !item.archived && item.workspaceId === input?.workspaceId)
        .map(appSessionOf);
      return { items: listed, hasMore: false, nextPageToken: null, total: listed.length };
    });
    initClientApi(createFakeKimiWebApi({ listImportableSessions, importSessions, listSessions, ...overrides }));
    const events: { event: 'opened' | 'completed'; payload: CliSessionImportDialogTrack }[] = [];
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () =>
        h(CliSessionImportDialog, {
          getFsHome: async () => ({ home: '/Users/test' }),
          onTrack: (event, payload) => events.push({ event, payload }),
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    return { listImportableSessions, importSessions, listSessions, events };
  }

  function dirRows(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>('.cli-import-dialog__dir-row')];
  }

  function sessionRows(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>('.cli-import-dialog__session-row')];
  }

  function submitButton(): HTMLButtonElement {
    return document.querySelector<HTMLButtonElement>('.cli-import-dialog__submit')!;
  }

  it('groups candidates by directory in recency order with tri-state selection, search, and link lookup', async () => {
    mountDialog([
      candidate('s1', '修复 Windows Enter', '/Users/test/dev/kimi-code', 20),
      candidate('s2', '调整 /model 排队', '/Users/test/dev/kimi-code', 120),
      candidate('s3', '排查子代理', '/Users/test/dev/kimi-code', 180),
      candidate('m1', '写周报', '/Users/test/dev/mira', 10),
      candidate('m2', '整理表格', '/Users/test/dev/mira', 60),
    ]);
    await store.openDialog();
    await nextTick();
    await vi.waitFor(() => expect(dirRows()).toHaveLength(2));

    expect(dirRows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('mira'),
      expect.stringContaining('kimi-code'),
    ]);
    const kimiRow = dirRows()[1]!;
    expect(kimiRow.textContent).toContain('~/dev/kimi-code');
    expect(kimiRow.textContent).not.toContain('3');
    expect(sessionRows()[0]!.querySelector('.cli-import-dialog__session-title')!.textContent!.trim()).toBe('写周报');
    expect(sessionRows()[0]!.querySelector('.cli-import-dialog__session-time')!.textContent).toBe('10m');
    expect(submitButton().disabled).toBe(true);
    expect(document.body.textContent).toContain('未选择会话');

    const dirCheckbox = kimiRow.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    dirCheckbox.click();
    await nextTick();
    expect(document.body.textContent).toContain('已选 3 项');
    expect(submitButton().disabled).toBe(false);
    expect(submitButton().textContent).toContain('导入（3）');

    const s2Row = document.querySelector<HTMLElement>('[data-session-id="s2"]')!;
    s2Row.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await nextTick();
    expect(dirCheckbox.indeterminate).toBe(true);
    expect(document.body.textContent).toContain('已选 2 项');

    vi.useFakeTimers();
    const searchInput = document.querySelector<HTMLInputElement>('.cli-import-dialog__search-input')!;
    searchInput.value = 'mira';
    searchInput.dispatchEvent(new Event('input'));
    await nextTick();
    expect(store.loading).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(dirRows()).toHaveLength(1);
    expect(dirRows()[0]!.textContent).toContain('mira');

    searchInput.value = 'kimi-code://sessions/s3';
    searchInput.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(sessionRows()).toHaveLength(1);
    expect(sessionRows()[0]!.dataset['sessionId']).toBe('s3');

    searchInput.value = '不存在的会话';
    searchInput.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(document.body.textContent).toContain('未找到匹配的会话');
  });

  it('collapses and expands a directory from its name while the group checkbox keeps selecting its sessions', async () => {
    mountDialog([
      candidate('s1', '修复 Windows Enter', '/Users/test/dev/kimi-code', 20),
      candidate('s2', '调整 /model 排队', '/Users/test/dev/kimi-code', 120),
      candidate('m1', '写周报', '/Users/test/dev/mira', 10),
    ]);
    await store.openDialog();
    await vi.waitFor(() => expect(sessionRows()).toHaveLength(3));
    const kimiRow = dirRows().find((row) => row.textContent?.includes('kimi-code'))!;
    const toggle = kimiRow.querySelector<HTMLButtonElement>('.cli-import-dialog__dir-meta')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    toggle.click();
    await nextTick();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(sessionRows().map((row) => row.dataset['sessionId'])).toEqual(['m1']);
    expect(document.body.textContent).toContain('未选择会话');

    kimiRow.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await nextTick();
    expect(document.body.textContent).toContain('已选 2 项');

    toggle.click();
    await nextTick();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(sessionRows().map((row) => row.dataset['sessionId'])).toEqual(['m1', 's1', 's2']);
  });

  it('imports selected sessions, refreshes each imported project once through the session list, opens the newest one, and tracks counts', async () => {
    const candidates = [
      candidate('s1', '旧会话', '/Users/test/dev/kimi-code', 120),
      { ...candidate('s2', '更旧的会话', '/Users/test/dev/kimi-code', 180), workspaceId: 'wd_s1' },
      candidate('m1', '新会话', '/Users/test/dev/mira', 5),
    ];
    const getSession = vi.fn(async (): Promise<AppSession> => {
      throw new Error('single-session fetch failed');
    });
    const { importSessions, listSessions, events } = mountDialog(candidates, { getSession });
    await store.openDialog();
    await vi.waitFor(() => expect(sessionRows()).toHaveLength(3));
    expect(events[0]).toEqual({ event: 'opened', payload: { candidateCount: 3 } });

    for (const id of ['s1', 's2', 'm1']) {
      document
        .querySelector<HTMLElement>(`[data-session-id="${id}"]`)!
        .querySelector<HTMLInputElement>('input[type="checkbox"]')!
        .click();
    }
    await nextTick();
    submitButton().click();

    await vi.waitFor(() => expect(store.dialogOpen).toBe(false));
    expect(importSessions).toHaveBeenCalledTimes(1);
    expect(importSessions.mock.calls[0]![0].toSorted()).toEqual(['m1', 's1', 's2']);
    expect(importSessions.mock.calls[0]![1]).toBe('desktop');
    expect(sessionsStore().sessions.map((s) => s.id)).toEqual(['m1', 's1', 's2']);
    expect(listSessions.mock.calls.map(([input]) => input?.workspaceId).toSorted()).toEqual(['wd_m1', 'wd_s1']);
    expect(getSession).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(selectSession).toHaveBeenCalledWith('m1'));
    expect(events[1]).toEqual({
      event: 'completed',
      payload: { candidateCount: 3, selectedCount: 3, succeeded: 3, failed: 0 },
    });
  });

  it('shows a danger toast when every import fails and a warning toast on partial failure', async () => {
    toastSpy.mockClear();
    const items = [
      candidate('s1', '会话一', '/Users/test/dev/kimi-code', 10),
      candidate('s2', '会话二', '/Users/test/dev/kimi-code', 20),
    ];
    let failAll = true;
    const importSessions = vi.fn(async (ids: string[]) => ({
      results: ids.map((id, index) => (failAll || index > 0 ? { id, ok: false as const, error: 'boom' } : { id, ok: true as const })),
      succeeded: failAll ? 0 : 1,
      failed: failAll ? ids.length : ids.length - 1,
    }));
    mountDialog(items, { importSessions });
    await store.openDialog();
    await vi.waitFor(() => expect(sessionRows()).toHaveLength(2));

    sessionRows()[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await nextTick();
    submitButton().click();
    await vi.waitFor(() => expect(toastSpy).toHaveBeenCalledTimes(1));
    expect(toastSpy.mock.calls[0]![0]).toMatchObject({ variant: 'danger' });

    failAll = false;
    expect(store.dialogOpen).toBe(true);
    sessionRows()[1]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await nextTick();
    submitButton().click();
    await vi.waitFor(() => expect(toastSpy).toHaveBeenCalledTimes(2));
    expect(toastSpy.mock.calls[1]![0]).toMatchObject({ variant: 'warning' });
  });

  it('imports sessions selected before a search even while the search hides them', async () => {
    const { importSessions } = mountDialog([
      candidate('s1', '修复 Windows Enter', '/Users/test/dev/kimi-code', 20),
      candidate('s2', '调整 /model 排队', '/Users/test/dev/kimi-code', 30),
      candidate('m1', '写周报', '/Users/test/dev/mira', 10),
    ]);
    await store.openDialog();
    await vi.waitFor(() => expect(sessionRows()).toHaveLength(3));
    dirRows()
      .find((row) => row.textContent?.includes('kimi-code'))!
      .querySelector<HTMLInputElement>('input[type="checkbox"]')!
      .click();
    await nextTick();

    vi.useFakeTimers();
    const searchInput = document.querySelector<HTMLInputElement>('.cli-import-dialog__search-input')!;
    searchInput.value = '周报';
    searchInput.dispatchEvent(new Event('input'));
    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(sessionRows().map((row) => row.dataset['sessionId'])).toEqual(['m1']);
    sessionRows()[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await nextTick();
    expect(submitButton().textContent).toContain('导入（3）');
    vi.useRealTimers();

    submitButton().click();

    await vi.waitFor(() => expect(store.dialogOpen).toBe(false));
    expect(importSessions).toHaveBeenCalledTimes(1);
    expect(importSessions.mock.calls[0]![0].toSorted()).toEqual(['m1', 's1', 's2']);
  });

  it.each([
    { label: 'opens the newest active session when the newest import is archived', ids: ['a1', 's1'], opened: [['s1']] },
    { label: 'stays on the current session when every import is archived', ids: ['a1'], opened: [] },
  ])('$label', async ({ ids, opened }) => {
    const candidates = [
      { ...candidate('a1', '已归档的会话', '/Users/test/dev/kimi-code', 1), archived: true },
      candidate('s1', '进行中的会话', '/Users/test/dev/kimi-code', 30),
    ];
    const { events } = mountDialog(candidates);
    await store.openDialog();
    await vi.waitFor(() => expect(sessionRows()).toHaveLength(2));
    for (const id of ids) {
      document
        .querySelector<HTMLElement>(`[data-session-id="${id}"]`)!
        .querySelector<HTMLInputElement>('input[type="checkbox"]')!
        .click();
    }
    await nextTick();
    submitButton().click();

    await vi.waitFor(() => expect(events.map((entry) => entry.event)).toContain('completed'));
    expect(sessionsStore().sessions.map((s) => s.id)).toEqual(ids.filter((id) => id !== 'a1'));
    expect(selectSession.mock.calls).toEqual(opened);
  });

  it('keeps the existing projects when listing projects fails right after an import', async () => {
    const existing: AppWorkspace = {
      id: 'wd_existing',
      root: '/Users/test/dev/existing',
      name: 'existing',
      kind: 'implicit',
      additionalDirs: [],
      sessionCount: 1,
    };
    workspacesStore().applyWorkspaceList([existing], workspacesStore().removalCheckpoint());
    const candidates = [candidate('w1', '旧会话', '/Users/test/dev/kimi-code', 20)];
    const listWorkspaces = vi.fn(async (): Promise<AppWorkspace[]> => {
      throw new Error('daemon restarting');
    });
    const { events } = mountDialog(candidates, { listWorkspaces });
    await store.openDialog();
    await vi.waitFor(() => expect(sessionRows()).toHaveLength(1));
    sessionRows()[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await nextTick();
    submitButton().click();

    await vi.waitFor(() => expect(events.map((entry) => entry.event)).toContain('completed'));
    expect(listWorkspaces).toHaveBeenCalledTimes(1);
    expect(workspacesStore().workspaces.map((workspace) => workspace.id)).toEqual(['wd_existing']);
  });

  it('shows a load failure instead of the nothing-to-import empty state when candidates fail to load', async () => {
    mountDialog([], {
      listImportableSessions: vi.fn(async () => {
        throw new Error('daemon restarting');
      }),
    });
    await store.openDialog();
    await vi.waitFor(() => expect(store.loadError).toBe(true));
    await nextTick();

    const empty = document.querySelector('.cli-import-dialog__empty')!.textContent;
    expect(empty).toContain('加载会话失败');
    expect(empty).not.toContain('没有可导入的');
  });

  it('shows the nothing-to-import empty state when there are no candidates', async () => {
    mountDialog([]);
    await store.openDialog();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('没有可导入的 Kimi Code CLI 会话'),
    );
  });

  it('shows loading states, appends the next page into the same directory group, and selects only loaded group items', async () => {
    const p1 = deferred<{ total: number; groups: AppImportableSessionGroup[]; nextCursor?: string }>();
    const p2 = deferred<{ total: number; groups: AppImportableSessionGroup[]; nextCursor?: string }>();
    const listImportableSessions = vi
      .fn()
      .mockImplementationOnce(() => p1.promise)
      .mockImplementationOnce(() => p2.promise);
    mountDialog([], { listImportableSessions });

    const opening = store.openDialog();
    await nextTick();
    expect(store.loading).toBe(true);
    expect(document.querySelector('.cli-import-dialog__empty .ui-spinner')).not.toBeNull();

    p1.resolve({
      total: 3,
      groups: [groupOf('/Users/test/dev/kimi-code', [candidate('s1', '第一条', '/Users/test/dev/kimi-code', 5)], 3)],
      nextCursor: 'cursor-1',
    });
    await opening;
    await nextTick();
    expect(store.loading).toBe(false);
    expect(sessionRows()).toHaveLength(1);

    const dirCheckbox = dirRows()[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    dirCheckbox.click();
    await nextTick();
    expect(document.body.textContent).toContain('已选 1 项');

    const moreButton = document.querySelector<HTMLButtonElement>('.cli-import-dialog__more-button')!;
    moreButton.click();
    await nextTick();
    expect(store.loadingMore).toBe(true);
    expect(listImportableSessions).toHaveBeenLastCalledWith({
      target: 'desktop',
      clientKinds: ['cli'],
      limit: 50,
      cursor: 'cursor-1',
    });

    p2.resolve({
      total: 3,
      groups: [
        groupOf('/Users/test/dev/kimi-code', [
          candidate('s2', '第二条', '/Users/test/dev/kimi-code', 20),
          candidate('s3', '第三条', '/Users/test/dev/kimi-code', 40),
        ], 3),
      ],
    });
    await vi.waitFor(() => expect(store.loadingMore).toBe(false));
    await nextTick();

    expect(dirRows()).toHaveLength(1);
    expect(sessionRows().map((row) => row.dataset['sessionId'])).toEqual(['s1', 's2', 's3']);
    expect(dirCheckbox.indeterminate).toBe(true);
    expect(document.querySelector('.cli-import-dialog__more-button')).toBeNull();
    expect(document.body.textContent).toContain('已选 1 项');
  });

  it.each(['succeeds', 'fails'] as const)(
    'pages through search results after a load more for the previous query %s late',
    async (outcome) => {
      const mira = '/Users/test/dev/mira';
      const kimi = '/Users/test/dev/kimi-code';
      const matches = Array.from({ length: 55 }, (_, i) => candidate(`m${i + 1}`, `match ${i + 1}`, kimi, i + 1));
      const obsolete = deferred<{ total: number; groups: AppImportableSessionGroup[]; nextCursor?: string }>();
      const listImportableSessions = vi
        .fn()
        .mockResolvedValueOnce({
          total: 100,
          groups: [groupOf(mira, [candidate('o1', '原列表第一条', mira, 1)], 100)],
          nextCursor: 'orig-1',
        })
        .mockImplementationOnce(() => obsolete.promise)
        .mockResolvedValueOnce({ total: 55, groups: [groupOf(kimi, matches.slice(0, 50), 55)], nextCursor: 'match-1' })
        .mockResolvedValueOnce({ total: 55, groups: [groupOf(kimi, matches.slice(50), 55)] });
      mountDialog([], { listImportableSessions });

      await store.openDialog();
      await vi.waitFor(() => expect(sessionRows()).toHaveLength(1));
      document.querySelector<HTMLButtonElement>('.cli-import-dialog__more-button')!.click();
      await nextTick();
      expect(store.loadingMore).toBe(true);

      vi.useFakeTimers();
      const searchInput = document.querySelector<HTMLInputElement>('.cli-import-dialog__search-input')!;
      searchInput.value = 'match';
      searchInput.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(200);
      vi.useRealTimers();
      await vi.waitFor(() => expect(sessionRows()).toHaveLength(50));

      if (outcome === 'succeeds') {
        obsolete.resolve({
          total: 100,
          groups: [groupOf(mira, [candidate('o2', '原列表第二页', mira, 2)], 100)],
          nextCursor: 'orig-2',
        });
      } else {
        obsolete.reject(new Error('load more failed'));
      }
      await obsolete.promise.catch(() => undefined);
      await nextTick();

      expect(store.loadingMore).toBe(false);
      expect(store.loadMoreError).toBe(false);
      expect(store.nextCursor).toBe('match-1');
      const moreButton = document.querySelector<HTMLButtonElement>('.cli-import-dialog__more-button')!;
      expect(moreButton.textContent?.trim()).toBe('加载更多');

      moreButton.click();
      await vi.waitFor(() => expect(sessionRows()).toHaveLength(55));
      expect(listImportableSessions).toHaveBeenLastCalledWith({
        target: 'desktop',
        clientKinds: ['cli'],
        q: 'match',
        limit: 50,
        cursor: 'match-1',
      });
      expect(sessionRows().map((row) => row.dataset['sessionId'])).toEqual(matches.map((item) => item.id));
      expect(document.querySelector('.cli-import-dialog__more-button')).toBeNull();
    },
  );
});
