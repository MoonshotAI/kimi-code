// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

import type {
  AppImportableSession,
  AppImportableSessionGroup,
  AppVisibilityClientKind,
} from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi } from '@moonshot-ai/app-client/client';
import { cliSessionImportStore, sessionsStore } from '@moonshot-ai/app-client/stores';
import { createFakeKimiWebApi } from '@moonshot-ai/app-client/testing';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { deferred } from '@moonshot-ai/testkit/fixtures';

const { selectSession } = vi.hoisted(() => ({
  selectSession: vi.fn(async () => {}),
}));

vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@moonshot-ai/app-client/client')>()),
  useKimiWebClient: () => ({ selectSession }),
}));

import CliSessionImportDialog, {
  type CliSessionImportDialogTrack,
} from '../src/dialogs/CliSessionImportDialog.vue';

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
  const store = cliSessionImportStore();

  beforeEach(() => {
    vi.stubGlobal('kimiDesktop', {});
    store.reset();
    sessionsStore().setSessions([]);
    selectSession.mockClear();
  });

  afterEach(() => {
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
    const importSessions = vi.fn(async (ids: string[], _target: AppVisibilityClientKind) => ({
      results: ids.map((id) => ({ id, ok: true as const })),
      succeeded: ids.length,
      failed: 0,
    }));
    initClientApi(createFakeKimiWebApi({ listImportableSessions, importSessions, ...overrides }));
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
    return { listImportableSessions, importSessions, events };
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
    expect(sessionRows()[0]!.textContent).toBe('写周报');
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

  it('imports selected sessions, inserts every imported session into the sidebar, opens the newest one, and tracks counts', async () => {
    const candidates = [
      candidate('s1', '旧会话', '/Users/test/dev/kimi-code', 120),
      candidate('m1', '新会话', '/Users/test/dev/mira', 5),
    ];
    const { importSessions, events } = mountDialog(candidates, {
      getSession: async (id) => {
        const found = candidates.find((item) => item.id === id)!;
        return {
          id: found.id,
          title: found.title ?? '',
          createdAt: found.updatedAt,
          updatedAt: found.updatedAt,
          busy: false,
          mainTurnActive: false,
          pendingInteraction: 'none',
          archived: found.archived,
          cwd: found.cwd,
          model: 'testkit-model',
          messageCount: 1,
          workspaceId: found.workspaceId,
          visibility: ['desktop', 'cli'],
        };
      },
    });
    await store.openDialog();
    await vi.waitFor(() => expect(sessionRows()).toHaveLength(2));
    expect(events[0]).toEqual({ event: 'opened', payload: { candidateCount: 2 } });

    for (const id of ['s1', 'm1']) {
      document
        .querySelector<HTMLElement>(`[data-session-id="${id}"]`)!
        .querySelector<HTMLInputElement>('input[type="checkbox"]')!
        .click();
    }
    await nextTick();
    submitButton().click();

    await vi.waitFor(() => expect(store.dialogOpen).toBe(false));
    expect(importSessions).toHaveBeenCalledTimes(1);
    expect(importSessions.mock.calls[0]![0].toSorted()).toEqual(['m1', 's1']);
    expect(importSessions.mock.calls[0]![1]).toBe('desktop');
    expect(sessionsStore().sessions.map((s) => s.id)).toEqual(['m1', 's1']);
    await vi.waitFor(() => expect(selectSession).toHaveBeenCalledWith('m1'));
    expect(events[1]).toEqual({
      event: 'completed',
      payload: { candidateCount: 2, selectedCount: 2, succeeded: 2, failed: 0 },
    });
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

  it('shows the all-imported empty state when there are no candidates', async () => {
    mountDialog([]);
    await store.openDialog();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('所有 Kimi Code CLI 会话均已在桌面端显示'),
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
});
