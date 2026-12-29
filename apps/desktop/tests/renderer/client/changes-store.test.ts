import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonApiError, DaemonKimiWebApi, type GitStatusEntry, type KimiWebApi } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { changesScopeId, changesStore, changesViewKey, shownChangesScope, useChangesStore } from '../../../src/renderer/client/stores/changes';
import { refreshChangesForSession, useChanges } from '../../../src/renderer/client/composables/useChanges';

const apiMock = {
  getGitStatus: vi.fn(),
  getFileDiff: vi.fn(),
  getTurnFileChanges: vi.fn(),
  getTurnFileContent: vi.fn(),
  readFile: vi.fn(),
};

function baseStatus(overrides: Partial<GitStatusEntry> = {}): GitStatusEntry {
  return {
    branch: 'feat/changes',
    ahead: 2,
    behind: 0,
    entries: { 'src/a.ts': 'modified', 'src/b.ts': 'modified' },
    additions: 4,
    deletions: 2,
    pullRequest: null,
    head: 'abc1234',
    files: [
      {
        path: 'src/a.ts',
        indexStatus: 'modified',
        worktreeStatus: 'modified',
        stagedStats: { additions: 1, deletions: 1 },
        unstagedStats: { additions: 2, deletions: 0 },
      },
      {
        path: 'src/b.ts',
        indexStatus: 'added',
        worktreeStatus: 'unchanged',
        stagedStats: { additions: 1, deletions: 1 },
      },
      {
        path: 'src/new.ts',
        indexStatus: 'unchanged',
        worktreeStatus: 'untracked',
      },
    ],
    commits: [
      {
        sha: 'c'.repeat(40),
        shortSha: 'ccccccc',
        parents: ['d'.repeat(40)],
        author: 'Ada',
        email: 'ada@example.com',
        date: '2026-12-01T00:00:00Z',
        subject: 'feat: second',
        body: '',
        local: true,
      },
    ],
    refs: [{ name: 'origin/main', fullName: 'refs/remotes/origin/main', kind: 'remote', sha: 'd'.repeat(40) }],
    defaultBranch: 'origin/main',
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let storageData: Record<string, string>;

beforeEach(() => {
  storageData = {};
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storageData[key] ?? null,
    setItem: (key: string, value: string) => {
      storageData[key] = value;
    },
    removeItem: (key: string) => {
      delete storageData[key];
    },
    clear: () => {
      storageData = {};
    },
  });
  for (const mock of Object.values(apiMock)) mock.mockReset();
  changesStore().$reset();
  initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
});

afterEach(() => {
  resetClientApi();
  vi.unstubAllGlobals();
});

describe('changesStore and useChanges', () => {
  it('opens Changes and refreshes on demand while automatic reads wait behind busy background requests', async () => {
    const api = new DaemonKimiWebApi({
      origin: 'http://daemon.test',
      identity: { clientId: 'test', clientName: 'test', clientVersion: '0', clientUiMode: 'test' },
    });
    initClientApi(api);
    const release = deferred<void>();
    const requests: string[] = [];
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const { pathname } = new URL(new Request(input, init).url);
      requests.push(pathname);
      if (!pathname.endsWith('/fs:git_status')) {
        await release.promise;
        return Response.json({ code: 0, data: { warnings: [] } });
      }
      return Response.json({ code: 0, data: {
        branch: 'main', ahead: 0, behind: 0, additions: 1, deletions: 0, entries: { 'src/a.ts': 'modified' },
      } });
    });
    const { loadChanges, refreshChanges, changeFilesOf } = useChanges();
    const key = changesViewKey('s1');
    const busy = [api.getSessionWarnings('s1'), api.getSessionWarnings('s2')];
    try {
      await vi.waitFor(() => expect(requests).toHaveLength(2));
      const opening = loadChanges('s1');
      await vi.waitFor(() => expect(changeFilesOf(key).map(file => file.path)).toEqual(['src/a.ts']));
      expect(await opening).toBe(true);

      refreshChangesForSession('s1');
      const manual = refreshChanges('s1');
      await vi.waitFor(() => expect(changesStore().viewOf(key).refreshing).toBe(false));
      expect(await manual).toBe(true);
      expect(requests.filter(path => path.endsWith('/fs:git_status'))).toHaveLength(2);
    } finally {
      release.resolve();
      await Promise.all(busy);
      api.dispose();
      transport.mockRestore();
    }
  });

  it('keeps the revision and status at the same priority on scope changes and automatic reloads', async () => {
    const { selectScope, probeChanges } = useChanges();
    const background: boolean[] = [];
    let head = 'old';
    apiMock.getGitStatus.mockImplementation(async (_sid, _input, options) => {
      background.push(options?.background ?? true);
      return baseStatus({ head });
    });

    await selectScope('s1', 'branch', { root: '/repo', baseRef: 'origin/main' });
    expect(background).toEqual([false, false]);

    head = 'new';
    background.length = 0;
    expect(await probeChanges('s1', { root: '/repo' })).toBe(true);
    expect(background).toEqual([true, true, true]);
  });

  it('preserves the priority of a pending open when a turn ends, without promoting later refreshes', async () => {
    const key = changesViewKey('s1', '/repo');
    const pending = deferred<GitStatusEntry>();
    const reads: boolean[] = [];
    apiMock.getGitStatus.mockImplementation((_sid, _input, options) => {
      reads.push(options?.background ?? true);
      return reads.length === 1 ? pending.promise : Promise.resolve(baseStatus({ branch: 'latest' }));
    });

    const opened = useChanges().loadChanges('s1', { root: '/repo' });
    refreshChangesForSession('s1');
    pending.resolve(baseStatus({ branch: 'stale' }));
    expect(await opened).toBe(false);
    expect(changesStore().viewOf(key).status?.branch).toBe('latest');
    refreshChangesForSession('s1');
    expect(reads).toEqual([false, false, true]);
  });

  it('loads detailed git status and derives uncommitted, staged and unstaged file lists', async () => {
    apiMock.getGitStatus.mockResolvedValue(baseStatus());
    const { loadChanges, changeFilesOf } = useChanges();
    const key = changesViewKey('s1', '/repo');

    await loadChanges('s1', { root: '/repo' });
    expect(apiMock.getGitStatus).toHaveBeenCalledWith(
      's1',
      {
        root: '/repo',
        includePullRequest: true,
        includeUntracked: true,
        includeFileDetails: true,
        includeRepoOperation: true,
        commitLimit: 50,
        includeRefs: true,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    const uncommitted = changeFilesOf(key);
    expect(uncommitted.map((f) => [f.path, f.stagedState, f.additions, f.deletions])).toEqual([
      ['src/a.ts', 'part', 0, 0],
      ['src/b.ts', 'all', 0, 0],
      ['src/new.ts', 'none', null, null],
    ]);

    const { selectScope } = useChanges();
    await selectScope('s1', 'staged', { root: '/repo' });
    expect(changeFilesOf(key).map((f) => [f.path, f.additions, f.deletions])).toEqual([
      ['src/a.ts', 1, 1],
      ['src/b.ts', 1, 1],
    ]);

    await selectScope('s1', 'unstaged', { root: '/repo' });
    expect(changeFilesOf(key).map((f) => [f.path, f.additions, f.deletions])).toEqual([
      ['src/a.ts', 2, 0],
      ['src/new.ts', null, null],
    ]);
  });

  it('fetches revision file lists for commit and branch scopes and auto-selects the newest commit', async () => {
    const commitSha = 'c'.repeat(40);
    apiMock.getGitStatus.mockImplementation(async (_sid, input) => {
      if (input?.revision?.scope === 'commit') {
        return baseStatus({
          revision: {
            files: [{ path: 'src/committed.ts', indexStatus: 'added', worktreeStatus: 'unchanged', stagedStats: { additions: 9, deletions: 0 } }],
            additions: 9,
            deletions: 0,
            commit: baseStatus().commits![0],
          },
        });
      }
      if (input?.revision?.scope === 'branch') {
        return baseStatus({
          revision: {
            files: [{ path: 'src/a.ts', indexStatus: 'modified', worktreeStatus: 'unchanged', stagedStats: { additions: 5, deletions: 2 } }],
            additions: 5,
            deletions: 2,
            mergeBase: 'd'.repeat(40),
            base: 'origin/main',
          },
        });
      }
      return baseStatus();
    });
    const { loadChanges, selectScope, changeFilesOf } = useChanges();
    const key = changesViewKey('s1', '/repo');
    await loadChanges('s1', { root: '/repo' });

    await selectScope('s1', 'commit', { root: '/repo' });
    expect(changesStore().viewOf(key).commitSha).toBe(commitSha);
    expect(apiMock.getGitStatus).toHaveBeenCalledWith(
      's1',
      { root: '/repo', includePullRequest: false, revision: { scope: 'commit', ref: commitSha } },
      expect.anything(),
    );
    expect(changeFilesOf(key).map((f) => [f.path, f.additions])).toEqual([['src/committed.ts', 9]]);

    await selectScope('s1', 'branch', { root: '/repo' });
    expect(apiMock.getGitStatus).toHaveBeenCalledWith(
      's1',
      { root: '/repo', includePullRequest: false, revision: { scope: 'branch', base: 'origin/main' } },
      expect.anything(),
    );
    expect(changeFilesOf(key).map((f) => [f.path, f.additions, f.deletions])).toEqual([['src/a.ts', 5, 2]]);
  });

  it('does not let an aborted A-B-A status request overwrite the newer state', async () => {
    const slow = deferred<GitStatusEntry>();
    const fast = deferred<GitStatusEntry>();
    const controllers: AbortSignal[] = [];
    apiMock.getGitStatus.mockImplementation((_sid, _input, options) => {
      controllers.push(options!.signal!);
      return controllers.length === 1 ? slow.promise : fast.promise;
    });
    const { loadChanges } = useChanges();
    const key = changesViewKey('s1', '/repo');

    const first = loadChanges('s1', { root: '/repo' });
    const second = loadChanges('s1', { root: '/repo' });
    expect(controllers[0]?.aborted).toBe(true);

    fast.resolve(baseStatus({ branch: 'newer' }));
    await second;
    slow.resolve(baseStatus({ branch: 'stale' }));
    await first;

    expect(changesStore().viewOf(key).status?.branch).toBe('newer');
  });

  it('loads scoped git diffs and the staged and unstaged patches of partly staged files', async () => {
    apiMock.getGitStatus.mockResolvedValue(baseStatus());
    apiMock.getFileDiff.mockImplementation(async (_sid, path, input) => ({
      path,
      diff: input?.scope === 'staged'
        ? '@@ -1 +1 @@\n-old\n+staged\n'
        : input?.scope === 'unstaged'
          ? '@@ -1,0 +2,2 @@\n+unstaged1\n+unstaged2\n'
          : '@@ -1 +1,3 @@\n-old\n+staged\n+unstaged1\n+unstaged2\n',
      truncated: false,
    }));
    const { loadChanges, loadChangeDiff } = useChanges();
    const key = changesViewKey('s1', '/repo');
    await loadChanges('s1', { root: '/repo' });

    await loadChangeDiff('s1', 'src/a.ts', { root: '/repo', partlyStaged: true });
    const token = changesScopeId(changesStore().viewOf(key));
    const diff = changesStore().diffOf(changesStore().diffCacheKey(key, token, 'src/a.ts'))!;
    expect(diff.lines.filter((l) => l.type === 'add')).toHaveLength(3);
    expect(diff.stagingPatches?.staged.filter((l) => l.type === 'add')).toHaveLength(1);
    expect(diff.stagingPatches?.unstaged.filter((l) => l.type === 'add').map((l) => l.newNo)).toEqual([2, 3]);
    for (const scope of ['staged', 'unstaged']) {
      expect(apiMock.getFileDiff).toHaveBeenCalledWith(
        's1',
        'src/a.ts',
        { root: '/repo', scope, contextLines: 0, originalPath: undefined },
        expect.anything(),
      );
    }
  });

  it('lists untracked files of a branch as added with their line counts and leaves uncountable ones empty', async () => {
    apiMock.getGitStatus.mockImplementation(async (_sid, input) =>
      input?.revision === undefined
        ? baseStatus({ defaultBranch: 'origin/main' })
        : baseStatus({
            revision: {
              files: [
                { path: 'fresh.ts', indexStatus: 'unchanged', worktreeStatus: 'untracked', unstagedStats: { additions: 7, deletions: 0 } },
                { path: 'huge.log', indexStatus: 'unchanged', worktreeStatus: 'untracked' },
              ],
              additions: 7,
              deletions: 0,
            },
          }),
    );
    const { selectScope, changeFilesOf } = useChanges();
    const key = changesViewKey('s1', '/repo');
    await selectScope('s1', 'branch', { root: '/repo' });
    expect(changeFilesOf(key).map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ['fresh.ts', 'added', 7, 0],
      ['huge.log', 'added', null, null],
    ]);
    expect(changesStore().viewOf(key).loading).toBe(false);
  });

  it('shows a staged deletion recreated in the worktree as one modified file', async () => {
    apiMock.getGitStatus.mockResolvedValue(baseStatus({
      files: [{
        path: 'src/back.ts',
        indexStatus: 'deleted',
        worktreeStatus: 'untracked',
        stagedStats: { additions: 0, deletions: 10 },
        unstagedStats: { additions: 10, deletions: 0 },
        uncommittedStats: { additions: 1, deletions: 1 },
      }],
    }));
    const { loadChanges, changeFilesOf, selectScope } = useChanges();
    const key = changesViewKey('s1', '/repo');
    await loadChanges('s1', { root: '/repo' });
    expect(changeFilesOf(key)).toMatchObject([{ status: 'modified', stagedState: 'part', additions: 1, deletions: 1 }]);
    await selectScope('s1', 'staged', { root: '/repo' });
    expect(changeFilesOf(key)).toMatchObject([{ status: 'deleted', additions: 0, deletions: 10 }]);
    await selectScope('s1', 'unstaged', { root: '/repo' });
    expect(changeFilesOf(key)).toMatchObject([{ status: 'added', additions: 10, deletions: 0 }]);
  });

  it('rebuilds last-turn diffs from file history snapshots and handles binary or unrecorded turns', async () => {
    apiMock.getGitStatus.mockResolvedValue(baseStatus());
    apiMock.getTurnFileChanges.mockResolvedValue([
      { path: '/repo/src/turn.ts', status: 'modified', additions: 1, deletions: 1 },
      { path: '/repo/logo.png', status: 'modified', additions: 0, deletions: 0, binary: true },
    ]);
    apiMock.getTurnFileContent.mockImplementation(async (_sid, _turn, path, phase) => ({
      version: 1,
      content: path === '/repo/src/turn.ts' ? (phase === 'start' ? 'before\n' : 'after\n') : '',
    }));

    const { selectScope, changeFilesOf, loadChangeDiff } = useChanges();
    const key = changesViewKey('s1', '/repo');
    await selectScope('s1', 'turn', { root: '/repo', turnNumber: 7 });

    const files = changeFilesOf(key, '/repo');
    expect(files.map((f) => [f.path, f.additions, f.deletions, f.binary])).toEqual([
      ['src/turn.ts', 1, 1, undefined],
      ['logo.png', null, null, true],
    ]);

    await loadChangeDiff('s1', 'src/turn.ts', { root: '/repo', sourcePath: '/repo/src/turn.ts' });
    await loadChangeDiff('s1', 'logo.png', { root: '/repo', sourcePath: '/repo/logo.png', binary: true });
    const token = changesScopeId(changesStore().viewOf(key));
    const textDiff = changesStore().diffOf(changesStore().diffCacheKey(key, token, 'src/turn.ts'))!;
    const binDiff = changesStore().diffOf(changesStore().diffCacheKey(key, token, 'logo.png'))!;
    expect(textDiff.lines).toEqual([
      { type: 'del', text: 'before', oldNo: 1 },
      { type: 'add', text: 'after', newNo: 1 },
    ]);
    expect(binDiff.unavailable).toBe('binary');
    expect(apiMock.getTurnFileContent).not.toHaveBeenCalledWith('s1', 7, '/repo/logo.png', 'start');
  });

  it('keeps large scopes expanded by default, collapses lockfiles, and persists display preferences', async () => {
    const many = Array.from({ length: 65 }, (_, i) => ({
      path: `src/file-${i}.ts`,
      indexStatus: 'modified' as const,
      worktreeStatus: 'unchanged' as const,
    }));
    apiMock.getGitStatus.mockResolvedValue(baseStatus({
      files: [{ path: 'pnpm-lock.yaml', indexStatus: 'modified', worktreeStatus: 'unchanged' }],
    }));
    const { loadChanges } = useChanges();
    const key = changesViewKey('s1', '/repo');
    await loadChanges('s1', { root: '/repo' });
    expect(changesStore().isFileCollapsed(key, 'pnpm-lock.yaml')).toBe(true);

    apiMock.getGitStatus.mockResolvedValue(baseStatus({ files: many }));
    const largeKey = changesViewKey('s2', '/repo');
    await loadChanges('s2', { root: '/repo' });
    expect(changesStore().isFileCollapsed(largeKey, 'src/file-0.ts')).toBe(false);
    expect(changesStore().isFileCollapsed(largeKey, 'src/file-64.ts')).toBe(false);

    changesStore().updatePrefs({ layout: 'split', wrap: true });
    expect(JSON.parse(localStorage.getItem('kimi.changes-panel.prefs.v1')!)).toMatchObject({ layout: 'split', wrap: true });
  });

  it('defaults fresh profiles to the Auto diff layout and keeps saved layouts', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    });
    try {
      vi.resetModules();
      const fresh = await import('../../../src/renderer/client/stores/changes');
      expect(fresh.changesStore().prefs.layout).toBe('auto');

      storage.set('kimi.changes-panel.prefs.v1', JSON.stringify({ layout: 'unified', wrap: true }));
      vi.resetModules();
      const saved = await import('../../../src/renderer/client/stores/changes');
      expect(saved.changesStore().prefs).toMatchObject({ layout: 'unified', wrap: true });
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('wraps diff lines by default on phones and keeps an explicit choice', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', maxTouchPoints: 5 });
    const phone = useChangesStore(createPinia());
    expect(phone.prefs.wrap).toBe(true);
    phone.updatePrefs({ wrap: false });
    expect(useChangesStore(createPinia()).prefs.wrap).toBe(false);
  });

  it('selects the newest commit when entering commit scope before status has loaded', async () => {
    const commitSha = 'c'.repeat(40);
    apiMock.getGitStatus.mockImplementation(async (_sid, input) => {
      if (input?.revision?.scope === 'commit') {
        return baseStatus({
          revision: {
            files: [{ path: 'src/fresh.ts', indexStatus: 'added', worktreeStatus: 'unchanged', stagedStats: { additions: 2, deletions: 0 } }],
            additions: 2,
            deletions: 0,
          },
        });
      }
      return baseStatus();
    });
    const { selectScope, changeFilesOf } = useChanges();
    const key = changesViewKey('s1', '/repo');
    await selectScope('s1', 'commit', { root: '/repo' });

    expect(changesStore().viewOf(key).commitSha).toBe(commitSha);
    expect(changeFilesOf(key).map((f) => f.path)).toEqual(['src/fresh.ts']);
  });

  it('derives file status from the selected scope and uses net HEAD stats for uncommitted files', async () => {
    apiMock.getGitStatus.mockResolvedValue(baseStatus({
      files: [
        { path: 'added-then-deleted.ts', indexStatus: 'added', worktreeStatus: 'deleted', stagedStats: { additions: 5, deletions: 0 }, unstagedStats: { additions: 0, deletions: 5 } },
        { path: 'reverted.ts', indexStatus: 'modified', worktreeStatus: 'modified', stagedStats: { additions: 1, deletions: 1 }, unstagedStats: { additions: 1, deletions: 1 } },
        { path: 'net.ts', indexStatus: 'modified', worktreeStatus: 'modified', stagedStats: { additions: 2, deletions: 0 }, unstagedStats: { additions: 1, deletions: 2 }, uncommittedStats: { additions: 1, deletions: 0 } },
      ],
    }));
    const { loadChanges, selectScope, changeFilesOf } = useChanges();
    const key = changesViewKey('s1', '/repo');
    await loadChanges('s1', { root: '/repo' });

    const uncommitted = changeFilesOf(key);
    expect(uncommitted.find((f) => f.path === 'reverted.ts')).toMatchObject({ additions: 0, deletions: 0 });
    expect(uncommitted.find((f) => f.path === 'net.ts')).toMatchObject({ additions: 1, deletions: 0 });

    await selectScope('s1', 'unstaged', { root: '/repo' });
    expect(changeFilesOf(key).find((f) => f.path === 'added-then-deleted.ts')?.status).toBe('deleted');
  });

  it('versions mutable diff caches across reloads and preserves collapse state per scope', async () => {
    const many = Array.from({ length: 65 }, (_, i) => ({
      path: `src/file-${i}.ts`,
      indexStatus: 'modified' as const,
      worktreeStatus: 'unchanged' as const,
    }));
    apiMock.getGitStatus.mockImplementation(async (_sid, input) => {
      if (input?.revision?.scope === 'commit') {
        return baseStatus({
          files: [{ path: 'src/only.ts', indexStatus: 'modified', worktreeStatus: 'unchanged' }],
          revision: { files: [{ path: 'src/only.ts', indexStatus: 'modified', worktreeStatus: 'unchanged' }], additions: 1, deletions: 0 },
        });
      }
      return baseStatus({ files: many });
    });
    apiMock.getFileDiff.mockResolvedValueOnce({ path: 'src/file-0.ts', diff: '@@ -1 +1 @@\n-a\n+v1\n', truncated: false })
      .mockResolvedValueOnce({ path: 'src/file-0.ts', diff: '@@ -1 +1 @@\n-a\n+v2\n', truncated: false });

    const { loadChanges, selectScope, loadChangeDiff } = useChanges();
    const key = changesViewKey('s1', '/repo');
    await loadChanges('s1', { root: '/repo' });
    expect(changesStore().isFileCollapsed(key, 'src/file-0.ts')).toBe(false);
    await loadChangeDiff('s1', 'src/file-0.ts', { root: '/repo' });

    await selectScope('s1', 'commit', { root: '/repo', commitSha: 'c'.repeat(40) });
    expect(changesStore().isFileCollapsed(key, 'src/only.ts')).toBe(false);

    await selectScope('s1', 'uncommitted', { root: '/repo' });
    expect(changesStore().isFileCollapsed(key, 'src/file-0.ts')).toBe(false);
    expect(changesStore().isFileCollapsed(key, 'src/file-1.ts')).toBe(false);

    await loadChangeDiff('s1', 'src/file-0.ts', { root: '/repo' });
    const token = changesScopeId(changesStore().viewOf(key));
    const diff = changesStore().diffOf(changesStore().diffCacheKey(key, token, 'src/file-0.ts'));
    expect(diff?.lines.some((line) => line.text === 'v2')).toBe(true);
    expect(apiMock.getFileDiff).toHaveBeenCalledTimes(2);
  });

  it('keeps stale diff lines and scroll position while revalidating in the background', async () => {
    apiMock.getGitStatus.mockResolvedValue(baseStatus());
    apiMock.getFileDiff.mockResolvedValueOnce({ path: 'src/a.ts', diff: '@@ -1 +1 @@\n-old\n+v1\n', truncated: false });
    const { loadChanges, loadChangeDiff, refreshChanges } = useChanges();
    const key = changesViewKey('s1', '/repo');
    await loadChanges('s1', { root: '/repo' });
    await loadChangeDiff('s1', 'src/a.ts', { root: '/repo' });

    const id = changesScopeId(changesStore().viewOf(key));
    const cacheKey = changesStore().diffCacheKey(key, id, 'src/a.ts');
    expect(changesStore().diffOf(cacheKey)?.lines.some((line) => line.text === 'v1')).toBe(true);
    changesStore().setScrollTop(key, 420);

    const pendingDiff = deferred<{ path: string; diff: string; truncated: boolean }>();
    apiMock.getFileDiff.mockImplementationOnce(() => pendingDiff.promise);
    await refreshChanges('s1', { root: '/repo' });

    const pendingLoad = loadChangeDiff('s1', 'src/a.ts', { root: '/repo' });
    const during = changesStore().diffOf(cacheKey)!;
    expect(during.refreshing).toBe(true);
    expect(during.loading).toBe(false);
    expect(during.lines.some((line) => line.text === 'v1')).toBe(true);
    expect(changesStore().scrollTopOf(key)).toBe(420);

    pendingDiff.resolve({ path: 'src/a.ts', diff: '@@ -1 +1 @@\n-old\n+v2\n', truncated: false });
    await pendingLoad;
    const after = changesStore().diffOf(cacheKey)!;
    expect(after.refreshing).toBe(false);
    expect(after.lines.some((line) => line.text === 'v2')).toBe(true);
  });

  describe('live updates', () => {
    const key = changesViewKey('s1', '/repo');

    it('reuses file summaries whose status did not change', async () => {
      apiMock.getGitStatus.mockResolvedValueOnce(baseStatus());
      const { loadChanges, changeFilesOf } = useChanges();
      await loadChanges('s1', { root: '/repo' });
      const before = changeFilesOf(key);

      const files = baseStatus().files!.map((file) =>
        file.path === 'src/b.ts' ? { ...file, uncommittedStats: { additions: 5, deletions: 1 } } : file,
      );
      apiMock.getGitStatus.mockResolvedValueOnce(baseStatus({ files }));
      await loadChanges('s1', { root: '/repo' });
      const after = changeFilesOf(key);

      expect(after.find((f) => f.path === 'src/a.ts')).toBe(before.find((f) => f.path === 'src/a.ts'));
      expect(after.find((f) => f.path === 'src/b.ts')).not.toBe(before.find((f) => f.path === 'src/b.ts'));
      expect(after.find((f) => f.path === 'src/b.ts')?.additions).toBe(5);
    });

    it('reloads from a cheap status probe only when the working tree or HEAD moved', async () => {
      apiMock.getGitStatus.mockResolvedValue(baseStatus());
      const { loadChanges, probeChanges } = useChanges();
      await loadChanges('s1', { root: '/repo' });
      apiMock.getGitStatus.mockClear();

      await expect(probeChanges('s1', { root: '/repo' })).resolves.toBe(false);
      expect(apiMock.getGitStatus).toHaveBeenCalledTimes(1);
      expect(apiMock.getGitStatus.mock.calls[0]![1]).toEqual({
        root: '/repo',
        includePullRequest: false,
        includeUntracked: true,
        includeFileDetails: true,
      });

      apiMock.getGitStatus.mockResolvedValue(baseStatus({ branch: 'other', head: 'def5678' }));
      await expect(probeChanges('s1', { root: '/repo' })).resolves.toBe(true);
      expect(changesStore().viewOf(key).status?.branch).toBe('other');
      expect(apiMock.getGitStatus).toHaveBeenCalledTimes(3);
    });

    it('reports an on-screen file as changed when its etag moves, even with the same line counts', async () => {
      const etags = ['e1', 'e1', 'e2'];
      apiMock.readFile.mockImplementation(async () => ({ etag: etags.shift() }));
      const { probeFileChanges } = useChanges();

      await expect(probeFileChanges('s1', ['src/a.ts'], { root: '/repo' })).resolves.toEqual(['src/a.ts']);
      await expect(probeFileChanges('s1', ['src/a.ts'], { root: '/repo' })).resolves.toEqual([]);
      await expect(probeFileChanges('s1', ['src/a.ts'], { root: '/repo' })).resolves.toEqual(['src/a.ts']);
      expect(apiMock.readFile).toHaveBeenCalledWith('s1', { path: '/repo/src/a.ts', length: 1 });
    });

    it('marks an open view stale when a probe fails and reloads it once git works again', async () => {
      apiMock.getGitStatus.mockResolvedValue(baseStatus());
      const { loadChanges, probeChanges } = useChanges();
      await expect(loadChanges('s1', { root: '/repo' })).resolves.toBe(true);
      const view = changesStore().viewOf(key);
      const version = view.statusVersion;

      apiMock.getGitStatus.mockRejectedValue(new Error('fatal: bad index'));
      await expect(probeChanges('s1', { root: '/repo' })).rejects.toThrow('bad index');
      expect(view).toMatchObject({ staleError: 'fatal: bad index', error: null, statusVersion: version });
      expect(view.status?.branch).toBe('feat/changes');

      apiMock.getGitStatus.mockResolvedValue(baseStatus());
      await expect(probeChanges('s1', { root: '/repo' })).resolves.toBe(true);
      expect(view).toMatchObject({ staleError: null, statusVersion: version + 1 });
      await expect(probeChanges('s1', { root: '/repo' })).resolves.toBe(false);
    });

    it('clears a failed refresh from the probe although the status did not change', async () => {
      apiMock.getGitStatus.mockResolvedValue(baseStatus());
      const { loadChanges, refreshChanges, probeChanges } = useChanges();
      await loadChanges('s1', { root: '/repo' });
      apiMock.getGitStatus.mockRejectedValueOnce(new Error('fatal: bad index'));
      await expect(refreshChanges('s1', { root: '/repo' })).resolves.toBe(false);
      expect(changesStore().viewOf(key).error).toBe('fatal: bad index');
      await expect(probeChanges('s1', { root: '/repo' })).resolves.toBe(true);
      expect(changesStore().viewOf(key).error).toBeNull();
    });

    it('keeps showing a bad base until comparing with it works, without reloading on every probe', async () => {
      let broken = true;
      apiMock.getGitStatus.mockImplementation(async (_sid: string, input: { revision?: unknown }) => {
        if (input.revision && broken) throw new Error('unknown commit: gone');
        return input.revision ? { ...baseStatus(), revision: { files: [], additions: 0, deletions: 0 } } : baseStatus();
      });
      const { loadChanges, selectScope, probeChanges } = useChanges();
      await loadChanges('s1', { root: '/repo' });
      await selectScope('s1', 'branch', { root: '/repo', baseRef: 'gone' });
      const view = changesStore().viewOf(key);
      expect(view.error).toBe('unknown commit: gone');
      await expect(probeChanges('s1', { root: '/repo' })).rejects.toThrow('gone');
      expect(view.error).toBe('unknown commit: gone');
      broken = false;
      await expect(probeChanges('s1', { root: '/repo' })).resolves.toBe(true);
      expect(view.error).toBeNull();
    });

    const unknownCommit = (): DaemonApiError => new DaemonApiError({ code: 40409, msg: 'unknown commit: gone', requestId: 'r1' });

    it('tells a found base, a missing base and a failed check apart without touching the view', async () => {
      const { loadChanges, checkBase } = useChanges();
      apiMock.getGitStatus.mockResolvedValue(baseStatus());
      await loadChanges('s1', { root: '/repo' });
      const before = JSON.stringify(changesStore().viewOf(key));

      await expect(checkBase('s1', 'main', { root: '/repo' })).resolves.toBe('found');
      expect(apiMock.getGitStatus.mock.lastCall![1]).toMatchObject({ root: '/repo', revision: { scope: 'commit', ref: 'main' } });
      apiMock.getGitStatus.mockRejectedValueOnce(unknownCommit());
      await expect(checkBase('s1', 'gone', { root: '/repo' })).resolves.toBe('missing');
      apiMock.getGitStatus.mockRejectedValueOnce(new Error('offline'));
      await expect(checkBase('s1', 'main', { root: '/repo' })).resolves.toBe('failed');
      expect(JSON.stringify(changesStore().viewOf(key))).toBe(before);
    });

    it('drops the old files when a base disappears and brings them back when it returns', async () => {
      let gone = false;
      apiMock.getGitStatus.mockImplementation(async (_sid: string, input: { revision?: unknown }) => {
        if (input.revision && gone) throw unknownCommit();
        return input.revision ? { ...baseStatus(), revision: { files: [{ path: 'src/a.ts', indexStatus: 'modified', worktreeStatus: 'unchanged' }], additions: 1, deletions: 0 } } : baseStatus();
      });
      const { selectScope, loadChanges, probeChanges, changeFilesOf } = useChanges();
      await selectScope('s1', 'branch', { root: '/repo', baseRef: 'gone' });
      const view = changesStore().viewOf(key);
      expect(changeFilesOf(key)).toHaveLength(1);

      gone = true;
      await loadChanges('s1', { root: '/repo' });
      expect(view).toMatchObject({ missingBase: 'gone', error: null, revision: null });
      expect(changeFilesOf(key)).toEqual([]);

      gone = false;
      await expect(probeChanges('s1', { root: '/repo' })).resolves.toBe(true);
      expect(view.missingBase).toBeNull();
      expect(changeFilesOf(key)).toHaveLength(1);
    });

    it('keeps the update error while a retry is running', async () => {
      const { loadChanges } = useChanges();
      apiMock.getGitStatus.mockResolvedValueOnce(baseStatus());
      await loadChanges('s1', { root: '/repo' });
      apiMock.getGitStatus.mockRejectedValueOnce(new Error('offline'));
      await loadChanges('s1', { root: '/repo' });
      const view = changesStore().viewOf(key);
      const pending = deferred<GitStatusEntry>();
      apiMock.getGitStatus.mockReturnValueOnce(pending.promise);
      const retry = loadChanges('s1', { root: '/repo' });
      expect(view.error).toBe('offline');
      pending.resolve(baseStatus());
      await retry;
      expect(view.error).toBeNull();
    });

    it('keeps panel state per session and clears it with the session', () => {
      const store = changesStore();
      store.panelStateOf(changesViewKey('s1', '/repo')).commentDraft = 'mine';
      expect(store.panelStateOf(changesViewKey('s2', '/repo')).commentDraft).toBe('');
      store.panelStateOf(changesViewKey('s2', '/repo')).treeFilter = 'other';
      store.$resetSession('s1');
      expect(store.panelStateOf(changesViewKey('s1', '/repo')).commentDraft).toBe('');
      expect(store.panelStateOf(changesViewKey('s2', '/repo')).treeFilter).toBe('other');
    });

    it('does not warn about git for the last turn of a folder that never had a git status', async () => {
      apiMock.getGitStatus.mockRejectedValue(new Error('not a git repository'));
      apiMock.getTurnFileChanges.mockResolvedValue([]);
      const { selectScope, refreshChanges } = useChanges();
      await selectScope('s1', 'turn', { root: '/repo', turnNumber: 1 });
      expect(changesStore().viewOf(key).staleError).toBeNull();
      await expect(refreshChanges('s1', { root: '/repo' })).resolves.toBe(true);
    });

    it('moves revealed lines with the old side of the diff', async () => {
      const patch = (start: number): string => `@@ -${start},3 +${start},3 @@\n one\n-two\n+2\n three\n`;
      apiMock.getGitStatus.mockResolvedValue(baseStatus());
      const { loadChanges, loadChangeDiff } = useChanges();
      await loadChanges('s1', { root: '/repo' });
      const cacheKey = changesStore().diffCacheKey(key, 'uncommitted', 'src/b.ts');
      apiMock.getFileDiff.mockResolvedValueOnce({ path: 'src/b.ts', diff: patch(5), truncated: false });
      await loadChangeDiff('s1', 'src/b.ts', { root: '/repo' });
      changesStore().revealLines(cacheKey, [5, 5]);
      apiMock.getFileDiff.mockResolvedValueOnce({ path: 'src/b.ts', diff: patch(6), truncated: false });
      await loadChangeDiff('s1', 'src/b.ts', { root: '/repo', force: true });
      expect(changesStore().revealedLinesOf(cacheKey)).toEqual([[6, 6]]);
    });

    it('does not probe a view that has no status yet', async () => {
      const { probeChanges } = useChanges();
      await expect(probeChanges('s1', { root: '/repo' })).resolves.toBe(false);
      expect(apiMock.getGitStatus).not.toHaveBeenCalled();
    });
  });

  describe('on a server that does not know the file details', () => {
    const key = changesViewKey('s1', '/repo');
    const olderStatus = (entries: GitStatusEntry['entries'] = { 'src/a.ts': 'modified', 'new/': 'untracked' }): GitStatusEntry => ({
      branch: 'feat/changes',
      ahead: 2,
      behind: 0,
      entries,
      additions: 4,
      deletions: 2,
      pullRequest: null,
      head: 'abc1234',
    });
    const revision = { files: [{ path: 'src/branch.ts', indexStatus: 'modified', worktreeStatus: 'unchanged' }], additions: 0, deletions: 0 };
    const shown = () => shownChangesScope(changesStore().viewOf(key));

    it.each(['staged', 'unstaged', 'branch', 'commit'] as const)('shows Uncommitted instead of %s and never asks for the other view', async (scope) => {
      apiMock.getGitStatus.mockResolvedValue(olderStatus());
      apiMock.getFileDiff.mockResolvedValue({ path: 'src/a.ts', diff: '@@ -1 +1 @@\n-a\n+b\n', truncated: false });
      const store = changesStore();
      const { loadChanges, loadChangeDiff, changeFilesOf } = useChanges();
      store.setScope(key, scope, { commitSha: 'c'.repeat(40), baseRef: 'typed' });

      await loadChanges('s1', { root: '/repo' });
      expect(shown()).toBe('uncommitted');
      expect(apiMock.getGitStatus).toHaveBeenCalledTimes(1);
      expect(changeFilesOf(key).map((file) => [file.path, file.status, file.stagedState, file.additions])).toEqual([
        ['src/a.ts', 'modified', 'none', null],
        ['new/', 'added', 'none', null],
      ]);

      await loadChangeDiff('s1', 'src/a.ts', { root: '/repo' });
      expect(apiMock.getFileDiff.mock.calls.map((call) => call[2].scope)).toEqual(['uncommitted']);
      expect(store.diffOf(store.diffCacheKey(key, 'uncommitted', 'src/a.ts'))?.lines.length).toBeGreaterThan(0);
    });

    it('does not start loading another view that is requested later', async () => {
      apiMock.getGitStatus.mockResolvedValue(olderStatus());
      const store = changesStore();
      await useChanges().loadChanges('s1', { root: '/repo' });
      store.setScope(key, 'branch');
      expect(shown()).toBe('uncommitted');
      expect(store.viewOf(key).loading).toBe(false);
      store.setScope(key, 'turn', { turnNumber: 1 });
      expect(shown()).toBe('turn');
      expect(store.viewOf(key).loading).toBe(true);
    });

    it('returns to the remembered view in one step once the server knows the details', async () => {
      apiMock.getGitStatus.mockResolvedValue(olderStatus({}));
      const store = changesStore();
      const { loadChanges, probeChanges, changeFilesOf } = useChanges();
      store.setScope(key, 'branch');
      await loadChanges('s1', { root: '/repo' });
      expect(await probeChanges('s1', { root: '/repo' })).toBe(false);

      const branch = deferred<GitStatusEntry>();
      apiMock.getGitStatus.mockImplementation((_sid: string, input: { revision?: unknown }) =>
        input.revision === undefined ? Promise.resolve(baseStatus({ entries: {}, files: [] })) : branch.promise);
      const probe = probeChanges('s1', { root: '/repo' });
      await vi.waitFor(() => expect(apiMock.getGitStatus).toHaveBeenLastCalledWith('s1', expect.objectContaining({ revision: { scope: 'branch', base: 'origin/main' } }), expect.anything()));
      expect(shown()).toBe('uncommitted');
      branch.resolve(baseStatus({ revision } as Partial<GitStatusEntry>));
      expect(await probe).toBe(true);
      expect(shown()).toBe('branch');
      expect(changeFilesOf(key).map((file) => file.path)).toEqual(['src/branch.ts']);
    });

    it('says a new folder has no diff instead of calling it unchanged', async () => {
      apiMock.getGitStatus.mockResolvedValue(olderStatus());
      const store = changesStore();
      const { loadChanges, loadChangeDiff } = useChanges();
      await loadChanges('s1', { root: '/repo' });
      await loadChangeDiff('s1', 'new/', { root: '/repo' });
      expect(apiMock.getFileDiff).not.toHaveBeenCalled();
      expect(store.diffOf(store.diffCacheKey(key, 'uncommitted', 'new/'))?.unavailable).toBe('missing');
    });

    it.each([
      ['the folder is not a git repository', () => Promise.reject(new DaemonApiError({ code: 40907, msg: 'git unavailable at /repo: fatal: not a git repository', requestId: 'r' }))],
      ['the tree is clean', () => Promise.resolve(baseStatus({ entries: {}, files: [] }))],
      ['git could not count lines', () => Promise.resolve(baseStatus({ statsError: 'git diff-files: fatal' }))],
    ])('keeps the requested view of a current server when %s', async (_case, answer) => {
      apiMock.getGitStatus.mockImplementation(answer);
      changesStore().setScope(key, 'staged');
      await useChanges().loadChanges('s1', { root: '/repo' });
      expect(shown()).toBe('staged');
    });

    it('keeps the requested view while there is no answer yet', () => {
      apiMock.getGitStatus.mockReturnValue(new Promise(() => {}));
      changesStore().setScope(key, 'staged');
      void useChanges().loadChanges('s1', { root: '/repo' });
      expect(shown()).toBe('staged');
      expect(changesStore().viewOf(key).loading).toBe(true);
    });

    it('keeps the requested view when git breaks after a good answer', async () => {
      apiMock.getGitStatus.mockResolvedValueOnce(baseStatus()).mockRejectedValue(new Error('git unavailable at /repo: index file corrupt'));
      const { loadChanges, refreshChanges } = useChanges();
      changesStore().setScope(key, 'staged');
      await loadChanges('s1', { root: '/repo' });
      await refreshChanges('s1', { root: '/repo' });
      expect(changesStore().viewOf(key).error).not.toBeNull();
      expect(shown()).toBe('staged');
    });
  });

  it('keeps request generations unique across session disposal from another instance', async () => {
    const stale = deferred<GitStatusEntry>();
    let call = 0;
    apiMock.getGitStatus.mockImplementation(() => (++call === 1 ? stale.promise : Promise.resolve(baseStatus({ branch: 'fresh' }))));
    const first = useChanges();
    const second = useChanges();
    const key = changesViewKey('s1', '/repo');

    const pending = first.loadChanges('s1', { root: '/repo' });
    second.disposeSession('s1');
    await second.loadChanges('s1', { root: '/repo' });
    stale.resolve(baseStatus({ branch: 'stale' }));
    await pending;

    expect(changesStore().viewOf(key).status?.branch).toBe('fresh');
  });
});
