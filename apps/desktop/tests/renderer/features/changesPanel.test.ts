// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { DaemonApiError, type GitStatusEntry, type KimiWebApi } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { changesStore } from '../../../src/renderer/client/stores/changes';
import { useChanges } from '../../../src/renderer/client/composables/useChanges';
import { orderChangeFiles, fuzzyFilterFiles, buildChangeTreeRows } from '../../../src/renderer/features/changes/changesNavigation';
import ChangesPanel from '../../../src/renderer/features/changes/ChangesPanel.vue';
import TurnFilesSummary from '../../../src/renderer/features/chat/TurnFilesSummary.vue';
import { panelApiKey } from '../../../src/renderer/client/panel';

const apiMock = {
  getGitStatus: vi.fn(),
  getFileDiff: vi.fn(),
  getTurnFileChanges: vi.fn(),
  readFile: vi.fn(),
};

let app: App | undefined;
let host: HTMLDivElement | undefined;

function statusFixture(): GitStatusEntry {
  return {
    branch: 'feat/changes-panel',
    ahead: 2,
    behind: 0,
    upstream: 'origin/feat/changes-panel',
    entries: { 'src/gitService.ts': 'modified', 'src/gitService.test.ts': 'modified' },
    additions: 6,
    deletions: 2,
    pullRequest: { number: 5352, state: 'draft', url: 'https://example.com/pull/5352' },
    head: 'a41c9e2',
    files: [
      {
        path: 'src/gitService.ts',
        indexStatus: 'modified',
        worktreeStatus: 'modified',
        stagedStats: { additions: 2, deletions: 1 },
        unstagedStats: { additions: 1, deletions: 0 },
        uncommittedStats: { additions: 3, deletions: 1 },
      },
      {
        path: 'src/gitService.test.ts',
        indexStatus: 'unchanged',
        worktreeStatus: 'added',
        unstagedStats: { additions: 3, deletions: 1 },
        uncommittedStats: { additions: 3, deletions: 1 },
      },
    ],
    commits: [
      {
        sha: 'a'.repeat(40),
        shortSha: 'a41c9e2',
        parents: ['b'.repeat(40)],
        author: 'Mei Lin',
        email: 'mei@example.com',
        date: '2026-11-25T17:58:12+08:00',
        subject: 'feat(agent-core-v2): count untracked files',
        body: 'Details here',
        local: true,
      },
    ],
    refs: [{ name: 'origin/main', fullName: 'refs/remotes/origin/main', kind: 'remote', sha: 'b'.repeat(40) }],
    defaultBranch: 'origin/main',
  };
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  for (const mock of Object.values(apiMock)) mock.mockReset();
  changesStore().$reset();
  changesStore().updatePrefs({ layout: 'unified', wrap: false, showTree: true, testsLast: true, groupByFolder: false });
  apiMock.getGitStatus.mockImplementation(async (_sid, input) => {
    if (input?.revision?.scope === 'commit') {
      return {
        ...statusFixture(),
        revision: {
          files: [{ path: 'src/committed.ts', indexStatus: 'modified', worktreeStatus: 'unchanged', stagedStats: { additions: 1, deletions: 0 } }],
          additions: 1,
          deletions: 0,
          commit: statusFixture().commits![0],
        },
      };
    }
    return statusFixture();
  });
  apiMock.getFileDiff.mockImplementation(async (_sid, path) => ({
    path,
    diff: '@@ -10,1 +10,2 @@\n-old line\n+new line\n+another line\n',
    truncated: false,
  }));
  apiMock.readFile.mockResolvedValue({ size: 10 });
  initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  resetClientApi();
  vi.unstubAllGlobals();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

function mountPanel(turnNumber: number | null = 4) {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'], turnNumber });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  return host;
}

describe('changesNavigation', () => {
  it('orders source files before tests and fuzzy-matches file basenames', () => {
    const files = [
      { path: 'src/gitService.test.ts', status: 'added', stagedState: 'none', additions: 1, deletions: 0, generated: false },
      { path: 'pnpm-lock.yaml', status: 'modified', stagedState: 'none', additions: 1, deletions: 0, generated: true },
      { path: 'src/gitService.ts', status: 'modified', stagedState: 'none', additions: 1, deletions: 0, generated: false },
    ] as const;
    expect(orderChangeFiles(files, { testsLast: true, groupByFolder: false }).map((f) => f.path)).toEqual([
      'src/gitService.ts',
      'src/gitService.test.ts',
      'pnpm-lock.yaml',
    ]);
    expect(fuzzyFilterFiles(files, 'gitserv')[0]?.file.path).toBe('src/gitService.ts');
    const tree = buildChangeTreeRows(files, '');
    expect(tree.filter((r) => r.kind === 'file').map((r) => r.label)).toEqual(['gitService.test.ts', 'gitService.ts', 'pnpm-lock.yaml']);
  });
});

describe('ChangesPanel', () => {
  it('selects a different workspace root from the panel header', async () => {
    const selectRoot = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(ChangesPanel, { roots: ['/a', '/b'], cwd: '/b', onSelectRoot: selectRoot });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    await nextTick();

    expect(host.querySelector('.files-root-select-name')?.textContent).toBe('b');
    host.querySelector<HTMLButtonElement>('.files-root-select')!.click();
    await nextTick();
    const options = document.body.querySelectorAll<HTMLButtonElement>('.files-root-menu-name');
    expect([...options].map((option) => option.textContent)).toEqual(['a', 'b']);
    options[0]!.click();
    expect(selectRoot).toHaveBeenCalledExactlyOnceWith('/a');
  });

  it('renders branch, PR, scoped file cards and switches to commit scope', async () => {
    const el = mountPanel();
    await flush();

    expect(el.querySelector('.chdr-scope')?.textContent).toContain('Uncommitted');
    expect(el.querySelector('.chdr-scope')?.textContent).toContain('+6');
    expect(el.querySelector('.chdr-bn')?.textContent).toBe('feat/changes-panel');
    expect(el.querySelector('.chdr-pr')?.textContent).toContain('#5352');

    const cards = el.querySelectorAll<HTMLElement>('.cfc');
    expect(cards).toHaveLength(2);
    expect(cards[0]!.dataset.path).toBe('src/gitService.ts');
    expect(cards[0]!.textContent).toContain('Partly staged');
    expect(cards[0]!.querySelectorAll('.cdl-row').length).toBeGreaterThan(0);

    el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
    await flush();
    const menuItems = [...document.querySelectorAll<HTMLButtonElement>('.csm .ui-menu-item')];
    menuItems.find((b) => b.textContent?.includes('Commit'))!.click();
    await flush();
    const searchInput = document.querySelector<HTMLInputElement>('.csm .ui-menu-search__input')!;
    searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(document.querySelector('.csm .ui-menu-search__input')).toBeNull();
    expect(document.querySelector('.csm [aria-checked="true"]')?.textContent).toContain('Uncommitted');

    [...document.querySelectorAll<HTMLButtonElement>('.csm .ui-menu-item')].find((b) => b.textContent?.includes('Commit'))!.click();
    await flush();
    const commitItem = [...document.querySelectorAll<HTMLButtonElement>('.csm .ui-menu-item')].find((b) => b.textContent?.includes('a41c9e2'))!;
    commitItem.click();
    await flush();

    expect(el.querySelector('.chdr-scope')?.textContent).toContain('a41c9e2');
    expect(el.querySelector('.ccm-subj')?.textContent).toContain('count untracked files');
    expect(el.querySelector('.cfc')?.getAttribute('data-path')).toBe('src/committed.ts');
  });

  it('filters files in the jump box and toggles split layout', async () => {
    const el = mountPanel();
    await flush();

    const input = el.querySelector<HTMLInputElement>('.ctb-jump input')!;
    input.focus();
    input.value = 'test';
    input.dispatchEvent(new Event('input'));
    await flush();
    const options = el.querySelectorAll<HTMLButtonElement>('.ctb-qi');
    expect(options).toHaveLength(1);
    expect(options[0]!.textContent).toContain('gitService.test.ts');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();
    expect(el.querySelector('.ctb-qo')).toBeNull();

    const treeToggle = el.querySelector<HTMLButtonElement>('.ctb-actions button[aria-label="File tree"]')!;
    expect(treeToggle.disabled).toBe(false);
    expect(el.querySelector('.ctree')).not.toBeNull();
    treeToggle.click();
    await flush();
    expect(el.querySelector('.ctree')).toBeNull();
    treeToggle.click();
    await flush();
    expect(el.querySelector('.ctree')).not.toBeNull();

    [...el.querySelectorAll<HTMLButtonElement>('.ctb-seg button')].find((b) => b.textContent?.includes('Side by side'))!.click();
    await flush();
    expect(changesStore().prefs.layout).toBe('split');
    const firstRow = el.querySelector<HTMLElement>('.cdl-srow')!;
    expect(firstRow.hasAttribute('data-line')).toBe(false);
    expect(firstRow.querySelector('.cdl-left')?.getAttribute('data-line')).toBe('10');
    expect(firstRow.querySelector('.cdl-code:not(.cdl-left)')?.getAttribute('data-line')).toBe('10');
  });

  it('updates Last turn to the latest turn when reselected from the scope menu', async () => {
    apiMock.getTurnFileChanges.mockResolvedValue([{ path: 'src/turn.ts', status: 'modified', additions: 1, deletions: 0 }]);
    const el = mountPanel();
    await flush();
    await useChanges().selectScope('s1', 'turn', { root: '/repo', turnNumber: 2 });
    await flush();
    expect(changesStore().viewOf('s1\0/repo').turnNumber).toBe(2);

    el.querySelector<HTMLButtonElement>('.chdr-scope')!.click();
    await flush();
    [...document.querySelectorAll<HTMLButtonElement>('.csm .ui-menu-item')]
      .find((b) => b.textContent?.includes('Last turn'))!
      .click();
    await flush();
    expect(changesStore().viewOf('s1\0/repo').turnNumber).toBe(4);
  });

  it('toggles individual file cards and reloads reused cards when switching to Last turn', async () => {
    apiMock.getTurnFileChanges.mockResolvedValue([{ path: 'src/gitService.ts', status: 'modified', additions: 1, deletions: 1 }]);
    apiMock.getTurnFileContent = vi.fn().mockImplementation(async (_sid: string, _turn: number, _path: string, phase: string) => ({
      version: 1,
      content: phase === 'start' ? 'turn before\n' : 'turn after\n',
    }));
    initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
    const el = mountPanel();
    await flush();

    const firstCard = el.querySelector<HTMLElement>('.cfc[data-path="src/gitService.ts"]')!;
    expect(firstCard.classList.contains('is-open')).toBe(true);
    firstCard.querySelector<HTMLButtonElement>('.cfc-tw')!.click();
    await flush();
    expect(firstCard.classList.contains('is-open')).toBe(false);
    firstCard.querySelector<HTMLButtonElement>('.cfc-tw')!.click();
    await flush();
    expect(firstCard.classList.contains('is-open')).toBe(true);

    await useChanges().selectScope('s1', 'turn', { root: '/repo', turnNumber: 5 });
    await flush();
    const turnCard = el.querySelector<HTMLElement>('.cfc[data-path="src/gitService.ts"]')!;
    expect(turnCard.textContent).toContain('turn after');
  });

  describe('when git fails', () => {
    const gitError = (reason?: string) => new DaemonApiError({
      code: 40908, msg: 'git unavailable at /repo: fatal: broken', requestId: 'r', details: reason === undefined ? null : { reason },
    });

    it('says the first read failed, not that the folder is no repository, and reads again on retry', async () => {
      apiMock.getGitStatus.mockRejectedValue(gitError('git_failed'));
      const el = mountPanel();
      expect(el.textContent).not.toContain('0 files');
      await flush();
      expect(el.textContent).toContain('Couldn’t read git changes');
      expect(el.textContent).not.toContain('This folder is not a git repository.');
      expect(el.textContent).not.toContain('0 files');

      apiMock.getGitStatus.mockResolvedValue(statusFixture());
      [...el.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Retry')!.click();
      await flush();
      expect(el.querySelector('.cfc')).not.toBeNull();
      expect(el.textContent).not.toContain('Couldn’t read git changes');
    });

    it.each(['not_a_repository', undefined])('says the folder is no repository and offers no retry when the reason is %s', async (reason) => {
      apiMock.getGitStatus.mockRejectedValue(gitError(reason));
      const el = mountPanel();
      await flush();
      expect(el.textContent).toContain('This folder is not a git repository.');
      expect(el.textContent).toContain('0 files');
      expect([...el.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Retry')).toBe(false);
    });
  });

  it('shows a revision error banner even when repository status is already loaded', async () => {
    const el = mountPanel();
    await flush();
    apiMock.getGitStatus.mockImplementation(async (_sid, input) => {
      if (input?.revision?.scope === 'branch') throw new Error('unknown revision: no-such-branch');
      return statusFixture();
    });

    await useChanges().selectScope('s1', 'branch', { root: '/repo', baseRef: 'no-such-branch' });
    await flush();

    expect(el.querySelector('.cp-banner.is-error')?.textContent).toContain('no-such-branch');
  });

  it('emits attachComment when submitting an inline line comment', async () => {
    const attachComment = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(ChangesPanel, {
      sessionId: 's1',
      cwd: '/repo',
      root: '/repo',
      roots: ['/repo'],
      onAttachComment: attachComment,
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await flush();

    const plus = host.querySelector<HTMLButtonElement>('.cdl-row.is-add .cdl-plus')!;
    plus.click();
    await flush();
    const textarea = host.querySelector<HTMLTextAreaElement>('.ccb textarea')!;
    const submitBtn = host.querySelector<HTMLButtonElement>('.ccb-actions button:last-child')!;
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.querySelector('.ui-kbd')).not.toBeNull();
    textarea.value = 'Please rename this';
    textarea.dispatchEvent(new Event('input'));
    await flush();
    expect(submitBtn.disabled).toBe(false);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();

    expect(attachComment).toHaveBeenCalledTimes(1);
    expect(attachComment.mock.calls[0]![0]).toMatchObject({
      path: 'src/gitService.ts',
      line: 10,
      side: 'new',
      code: 'new line',
      comment: 'Please rename this',
    });
  });

  it('opens the Changes panel on the turn scope from the turn files summary card', async () => {
    const openDiff = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(TurnFilesSummary, {
      changes: [{ path: '/repo/src/a.ts', added: 3, removed: 1, status: 'modified', daemonTurnId: 7 }],
      turnId: 't1',
      daemonTurnId: 7,
      sessionId: 's1',
      cwd: '/repo',
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(panelApiKey, { openDiff } as never);
    app.mount(host);
    await nextTick();

    const button = host.querySelector<HTMLButtonElement>('.tf-review')!;
    expect(button.textContent).toBe('Review changes');
    button.click();
    expect(openDiff).toHaveBeenCalledExactlyOnceWith({ scope: 'turn', turnNumber: 7, turnNumbers: [7] });
  });

  it('reviews all continuation segments when a turn spans multiple daemon turns', async () => {
    const openDiff = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(TurnFilesSummary, {
      changes: [
        { path: '/repo/src/early.ts', added: 2, removed: 0, status: 'added', daemonTurnId: 5 },
        { path: '/repo/src/late.ts', added: 1, removed: 0, status: 'added', daemonTurnId: 7 },
      ],
      turnId: 't1',
      daemonTurnId: 7,
      sessionId: 's1',
      cwd: '/repo',
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(panelApiKey, { openDiff } as never);
    app.mount(host);
    await nextTick();

    host.querySelector<HTMLButtonElement>('.tf-review')!.click();
    expect(openDiff).toHaveBeenCalledWith({ scope: 'turn', turnNumber: 7, turnNumbers: [5, 7] });

    apiMock.getTurnFileChanges.mockImplementation(async (_sid: string, turn: number) =>
      turn === 5
        ? [{ path: '/repo/src/early.ts', status: 'added', additions: 2, deletions: 0 }]
        : [{ path: '/repo/src/late.ts', status: 'added', additions: 1, deletions: 0 }],
    );
    apiMock.getTurnFileContent = vi.fn().mockResolvedValue({ version: 1, content: 'line\n' });
    initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
    await useChanges().selectScope('s1', 'turn', { root: '/repo', turnNumber: 7 });
    changesStore().setScope('s1\0/repo', 'turn', { turnNumber: 7, turnNumbers: [5, 7] });
    await useChanges().loadChanges('s1', { root: '/repo' });
    const files = useChanges().changeFilesOf('s1\0/repo', '/repo');
    expect(files.map((f) => [f.path, f.turnNumber]).toSorted()).toEqual([
      ['src/early.ts', 5],
      ['src/late.ts', 7],
    ]);
  });

  it('reacts when the store scope is set externally via openDiff options', async () => {
    apiMock.getTurnFileChanges.mockResolvedValue([{ path: '/repo/src/turn-edit.ts', status: 'modified', additions: 2, deletions: 1 }]);
    const el = mountPanel();
    await flush();

    changesStore().setScope('s1\0/repo', 'turn', { turnNumber: 3 });
    await flush();

    expect(apiMock.getTurnFileChanges).toHaveBeenCalledWith('s1', 3, expect.anything());
    expect(el.querySelector('.chdr-scope')?.textContent).toContain('Last turn');
    expect(el.querySelector('.cfc')?.getAttribute('data-path')).toBe('src/turn-edit.ts');
  });

  it('keeps rendered diffs and restores scroll position when remounted across tab switches', async () => {
    let resolveDiff!: (value: { path: string; diff: string; truncated: boolean }) => void;
    const el = mountPanel();
    await flush();
    const list = el.querySelector<HTMLElement>('.cp-list')!;
    list.scrollTop = 180;
    list.dispatchEvent(new Event('scroll'));

    app!.unmount();
    host.remove();
    apiMock.getFileDiff.mockImplementationOnce(
      () => new Promise((resolve) => { resolveDiff = resolve; }),
    );

    const remounted = mountPanel();
    await nextTick();
    await nextTick();
    expect(remounted.querySelector('.cfc-loading')).toBeNull();
    expect(remounted.querySelectorAll('.cdl-row').length).toBeGreaterThan(0);
    await flush();
    expect(remounted.querySelector('.cfc-refresh-spinner')).not.toBeNull();
    expect(remounted.querySelector('.cp-list')!.scrollTop).toBe(180);

    resolveDiff({ path: 'src/gitService.ts', diff: '@@ -10,1 +10,2 @@\n-old line\n+new line\n+another line\n', truncated: false });
    await flush();
    expect(remounted.querySelector('.cp-list')!.scrollTop).toBe(180);
  });
});
