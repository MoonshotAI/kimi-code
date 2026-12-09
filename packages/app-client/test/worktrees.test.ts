import { describe, expect, it, mock } from 'bun:test';

import type {
  AppCreatedWorktree,
  AppSession,
  AppWorktreeListing,
  AppWorktreeRemovalCheck,
  KimiWebApi,
} from '@moonshot-ai/app-core/api';

import { useWorktrees } from '../src/composables/useWorktrees';

const listing: AppWorktreeListing = {
  repoRoot: '/repo',
  currentCheckoutRoot: '/repo',
  bare: false,
  worktrees: [{ path: '/repo/wt', name: 'wt', missing: false, managed: true }],
};

const created: AppCreatedWorktree = {
  worktree: { path: '/repo/wt2', name: 'wt2', missing: false, managed: true },
  repoRoot: '/repo',
  sourceRoot: '/repo',
  cwd: '/repo/wt2',
  cwdFallback: false,
  copiedFiles: [],
  sourceDirty: false,
};

const check: AppWorktreeRemovalCheck = {
  path: '/repo/wt',
  missing: false,
  uncommittedFiles: 2,
  uniqueCommits: 1,
  openSessionIds: [],
  closedSessionCount: 0,
};

function session(id: string, cwd: string): AppSession {
  return {
    id,
    title: '',
    createdAt: '',
    updatedAt: '',
    busy: false,
    mainTurnActive: false,
    pendingInteraction: 'none',
    lastTurnReason: undefined,
    archived: false,
    archivedAt: undefined,
    lastPrompt: undefined,
    cwd,
    model: '',
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalCostUsd: 0,
      contextTokens: 0,
      contextLimit: 0,
      turnCount: 0,
    },
    messageCount: 0,
    workspaceId: 'ws_1',
  } as AppSession;
}

function fakeApi(overrides: Partial<KimiWebApi> = {}): KimiWebApi {
  return {
    listWorktrees: () => Promise.resolve(listing),
    createWorktree: () => Promise.resolve(created),
    inspectWorktreeRemoval: () => Promise.resolve(check),
    removeWorktree: () => Promise.resolve({ deleted: true }),
    createSession: () => Promise.resolve(session('s1', '/repo/wt2')),
    moveSession: (_id, cwd) => Promise.resolve(session('s1', cwd)),
    ...overrides,
  } as unknown as KimiWebApi;
}

describe('useWorktrees', () => {
  it('refreshes the listing and clears the error', async () => {
    const worktrees = useWorktrees(fakeApi());
    await worktrees.refresh('ws_1');
    expect(worktrees.listing.value?.repoRoot).toBe('/repo');
    expect(worktrees.error.value).toBeNull();
  });

  it('creates a worktree and refreshes the listing', async () => {
    const calls: string[] = [];
    const worktrees = useWorktrees(
      fakeApi({
        listWorktrees: () => {
          calls.push('list');
          return Promise.resolve(listing);
        },
        createWorktree: () => {
          calls.push('create');
          return Promise.resolve(created);
        },
      }),
    );
    const result = await worktrees.create('ws_1', { name: 'wt2' });
    expect(result).toEqual(created);
    expect(calls).toEqual(['create', 'list']);
    expect(worktrees.creating.value).toBe(false);
  });

  it('inspects and removes a worktree', async () => {
    const worktrees = useWorktrees(fakeApi());
    expect(await worktrees.inspectRemoval('ws_1', { path: '/repo/wt' })).toEqual(check);
    expect(
      await worktrees.remove('ws_1', {
        path: '/repo/wt',
        discard: { uncommittedFiles: 2, uniqueCommits: 1 },
      }),
    ).toBe(true);
  });

  it('creates a session at the worktree with only its cwd', async () => {
    const createSession = mock(() => Promise.resolve(session('s1', '/repo/wt2')));
    const worktrees = useWorktrees(fakeApi({ createSession }));
    const createdSession = await worktrees.openSessionAt('ws_1', '/repo/wt2');
    expect(createSession).toHaveBeenCalledWith({ cwd: '/repo/wt2' });
    expect(createdSession.cwd).toBe('/repo/wt2');
    expect(createdSession.id).toBe('s1');
  });

  it('returns the moved session', async () => {
    const worktrees = useWorktrees(fakeApi());
    const moved = await worktrees.moveCurrentSession('s1', '/repo/wt2');
    expect(moved?.cwd).toBe('/repo/wt2');
  });

  it('keeps the previous listing and sets the error on failure', async () => {
    const listWorktrees = mock()
      .mockResolvedValueOnce(listing)
      .mockRejectedValueOnce(new Error('boom'));
    const worktrees = useWorktrees(fakeApi({ listWorktrees }));
    await worktrees.refresh('ws_1');
    await worktrees.refresh('ws_1');
    expect(worktrees.listing.value?.repoRoot).toBe('/repo');
    expect(worktrees.error.value).toBe('boom');
  });
});
