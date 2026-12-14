import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitStatusEntry, KimiWebApi } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi } from '../src/client/api';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';
import { changesScopeToken, changesStore, changesViewKey } from '../src/stores/changes';
import { useChanges } from '../src/composables/useChanges';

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
      ['src/a.ts', 'part', 3, 1],
      ['src/b.ts', 'all', 1, 1],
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

  it('loads scoped git diffs and companion staged hunks for partly staged files', async () => {
    apiMock.getGitStatus.mockResolvedValue(baseStatus());
    apiMock.getFileDiff.mockImplementation(async (_sid, path, input) => ({
      path,
      diff: input?.scope === 'staged'
        ? '@@ -1 +1 @@\n-old\n+staged\n'
        : '@@ -1 +1,3 @@\n-old\n+staged\n+unstaged1\n+unstaged2\n',
      truncated: false,
    }));
    const { loadChanges, loadChangeDiff } = useChanges();
    const key = changesViewKey('s1', '/repo');
    await loadChanges('s1', { root: '/repo' });

    await loadChangeDiff('s1', 'src/a.ts', { root: '/repo', partlyStaged: true });
    const token = changesScopeToken(changesStore().viewOf(key));
    const diff = changesStore().diffOf(changesStore().diffCacheKey(key, token, 'src/a.ts'))!;
    expect(diff.lines.filter((l) => l.type === 'add')).toHaveLength(3);
    expect(diff.stagedLines?.filter((l) => l.type === 'add')).toHaveLength(1);
    expect(apiMock.getFileDiff).toHaveBeenCalledWith(
      's1',
      'src/a.ts',
      { root: '/repo', scope: 'staged', originalPath: undefined },
      expect.anything(),
    );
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
    const token = changesScopeToken(changesStore().viewOf(key));
    const textDiff = changesStore().diffOf(changesStore().diffCacheKey(key, token, 'src/turn.ts'))!;
    const binDiff = changesStore().diffOf(changesStore().diffCacheKey(key, token, 'logo.png'))!;
    expect(textDiff.lines).toEqual([
      { type: 'del', text: 'before', oldNo: 1 },
      { type: 'add', text: 'after', newNo: 1 },
    ]);
    expect(binDiff.unavailable).toBe('binary');
    expect(apiMock.getTurnFileContent).not.toHaveBeenCalledWith('s1', 7, '/repo/logo.png', 'start');
  });

  it('collapses generated files and large scopes by default and persists display preferences', async () => {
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
    expect(changesStore().isFileCollapsed(largeKey, 'src/file-0.ts')).toBe(true);
    expect(changesStore().isFileCollapsed(largeKey, 'src/file-64.ts')).toBe(true);

    changesStore().updatePrefs({ layout: 'split', wrap: true });
    expect(JSON.parse(localStorage.getItem('kimi.changes-panel.prefs.v1')!)).toMatchObject({ layout: 'split', wrap: true });
  });
});
