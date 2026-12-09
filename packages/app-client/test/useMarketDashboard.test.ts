import { effectScope, ref } from 'vue';
import { expect, it, vi } from 'vitest';
import { useMarketDashboard } from '../src/composables/useMarketDashboard';

const project = (id: string, available = true) => ({ id, name: `Project ${id}`, available });

it('lists the visible projects and sends duplicate card IDs to their own project for each operation', async () => {
  const api = {
    listWorkspaceDirectory: vi.fn(),
    listMarketCards: vi.fn(async (workspaceId: string) => [{ workspaceId, cardId: 'shared' }]),
    getMarketCard: vi.fn(async (workspaceId: string, cardId: string) => ({ workspaceId, cardId })),
    refreshMarketCard: vi.fn(async (workspaceId: string, cardId: string) => ({ runId: 'run', card: { workspaceId, cardId } })),
    getMarketCardRun: vi.fn().mockResolvedValue({ runId: 'run' }),
    readMarketCardArtifact: vi.fn().mockResolvedValue(new Blob(['source row'])),
  };
  const projects = ref([project('A'), project('B'), project('offline', false)]);
  const scope = effectScope();
  try {
    const dashboard = scope.run(() => useMarketDashboard(projects, api))!;
    await Promise.resolve();
    expect(dashboard.cards.value.map(({ card, workspaceName }) => [card.workspaceId, card.cardId, workspaceName])).toEqual([
      ['A', 'shared', 'Project A'], ['B', 'shared', 'Project B'],
    ]);
    expect(new Set(dashboard.cards.value.map(row => row.key)).size).toBe(2);
    expect(dashboard.projects.value.find(item => item.id === 'offline')?.available).toBe(false);
    expect(api.listMarketCards.mock.calls.map(([id]) => id)).toEqual(['A', 'B']);
    expect(api.listWorkspaceDirectory).not.toHaveBeenCalled();
    expect(api.refreshMarketCard).not.toHaveBeenCalled();

    await dashboard.refresh('B', 'shared');
    await dashboard.readCard('A', 'shared');
    await dashboard.getRun('B', 'shared', 'run');
    await dashboard.readArtifact('A', 'shared', 'run', 'table');
    expect(api.refreshMarketCard.mock.calls).toEqual([['B', 'shared', expect.objectContaining({ idempotencyKey: expect.any(String) }), { signal: expect.any(AbortSignal) }]]);
    expect(api.getMarketCard.mock.calls).toEqual([['A', 'shared', { signal: expect.any(AbortSignal) }]]);
    expect(api.getMarketCardRun).toHaveBeenCalledWith('B', 'shared', 'run', { signal: expect.any(AbortSignal) });
    expect(api.readMarketCardArtifact).toHaveBeenCalledWith('A', 'shared', 'run', 'table', { signal: expect.any(AbortSignal) });
  } finally {
    scope.stop();
  }
});

it('isolates a failed project, retries only that project, and discards a removed project’s late responses', async () => {
  const late = Promise.withResolvers<{ workspaceId: string; cardId: string }[]>();
  const evidence = Promise.withResolvers<Blob>();
  const api = {
    listWorkspaceDirectory: vi.fn(),
    listMarketCards: vi.fn()
      .mockResolvedValueOnce([{ workspaceId: 'A', cardId: 'shared' }])
      .mockRejectedValueOnce(new Error('Project B failed'))
      .mockReturnValueOnce(late.promise),
    getMarketCard: vi.fn(), refreshMarketCard: vi.fn(), getMarketCardRun: vi.fn(),
    readMarketCardArtifact: vi.fn((_workspaceId: string, _cardId: string, _runId: string, _kind: string, options?: { signal?: AbortSignal }) => {
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      return evidence.promise;
    }),
  };
  const projects = ref([project('A'), project('B')]);
  const scope = effectScope();
  try {
    const dashboard = scope.run(() => useMarketDashboard(projects, api))!;
    await Promise.resolve();
    expect(dashboard.cards.value.map(row => row.workspaceId)).toEqual(['A']);
    expect(dashboard.projects.value.find(item => item.id === 'B')?.error).toBe('Project B failed');

    const reloading = dashboard.reload('B');
    const reading = dashboard.readArtifact('B', 'shared', 'run', 'table');
    const listSignal = api.listMarketCards.mock.calls[2]?.[1].signal as AbortSignal;
    const artifactSignal = api.readMarketCardArtifact.mock.calls[0]?.[4]?.signal;
    projects.value = [project('A')];
    expect(listSignal.aborted).toBe(true);
    expect(artifactSignal?.aborted).toBe(true);
    evidence.resolve(new Blob());
    late.resolve([{ workspaceId: 'B', cardId: 'shared' }]);
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    await reloading;
    expect(api.listMarketCards.mock.calls.map(([id]) => id)).toEqual(['A', 'B', 'B']);
    expect(dashboard.projects.value.map(item => item.id)).toEqual(['A']);
    expect(dashboard.cards.value.map(row => row.workspaceId)).toEqual(['A']);
  } finally {
    scope.stop();
  }
});

it('cancels a refresh and replaces the card when its project moves to another host', async () => {
  const first = { workspaceId: 'A', cardId: 'shared' };
  const second = { ...first, integrityError: 'New host evidence' };
  const pending = Promise.withResolvers<{ runId: string; card: typeof first }>();
  const api = {
    listWorkspaceDirectory: vi.fn(),
    listMarketCards: vi.fn().mockResolvedValueOnce([first]).mockResolvedValueOnce([second]),
    getMarketCard: vi.fn(), getMarketCardRun: vi.fn(), readMarketCardArtifact: vi.fn(),
    refreshMarketCard: vi.fn((_workspaceId: string, _cardId: string, _input: { idempotencyKey: string }, options?: { signal?: AbortSignal }) => {
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      return pending.promise;
    }),
  };
  const projects = ref([{ ...project('A'), hostId: 'one' }]);
  const scope = effectScope();
  try {
    const dashboard = scope.run(() => useMarketDashboard(projects, api))!;
    await Promise.resolve();
    const firstKey = dashboard.cards.value[0]?.key;
    const refreshing = dashboard.refresh('A', 'shared');
    expect(dashboard.cards.value[0]?.refreshing).toBe(true);
    const signal = api.refreshMarketCard.mock.calls[0]?.[3]?.signal;
    projects.value = [{ ...project('A'), hostId: 'two' }];
    expect(signal?.aborted).toBe(true);
    await Promise.resolve();
    expect(dashboard.cards.value[0]?.key).not.toBe(firstKey);
    pending.resolve({ runId: 'old', card: first });
    await refreshing;
    expect(dashboard.cards.value.map(row => row.card)).toEqual([second]);
    expect(dashboard.cards.value[0]?.refreshing).toBe(false);
  } finally {
    scope.stop();
  }
});

function directoryApi() {
  return {
    listWorkspaceDirectory: vi.fn().mockResolvedValue({ items: [], truncated: false }),
    listMarketCards: vi.fn().mockResolvedValue([{ workspaceId: 'A', cardId: 'healthy' }]),
    getMarketCard: vi.fn().mockResolvedValue({ workspaceId: 'A', cardId: 'healthy' }),
    refreshMarketCard: vi.fn(),
    getMarketCardRun: vi.fn().mockResolvedValue({ runId: 'run' }),
    readMarketCardArtifact: vi.fn().mockResolvedValue(new Blob(['source row'])),
  };
}

it('shows healthy cards before directory probes finish, reports every unavailable root and clears recovered roots on retry', async () => {
  const missing = Promise.withResolvers<{ items: never[]; truncated: boolean }>();
  const api = directoryApi();
  api.listWorkspaceDirectory.mockReturnValueOnce(missing.promise).mockRejectedValueOnce(new Error('Permission denied'));
  const projects = ref([{ ...project('A'), additionalDirs: ['/gone', '/restricted'] }]);
  const scope = effectScope();
  try {
    const dashboard = scope.run(() => useMarketDashboard(projects, api))!;
    await Promise.resolve();
    expect(dashboard.cards.value.map(row => row.card.cardId)).toEqual(['healthy']);
    expect(dashboard.loading.value).toBe(true);
    expect(api.listWorkspaceDirectory.mock.calls).toEqual([
      ['A', { path: '/gone', depth: 1 }], ['A', { path: '/restricted', depth: 1 }],
    ]);
    expect(await dashboard.getRun('A', 'healthy', 'run')).toEqual({ runId: 'run' });
    expect(await (await dashboard.readArtifact('A', 'healthy', 'run', 'raw')).text()).toBe('source row');
    missing.reject(new Error('Directory not found'));
    await vi.waitFor(() => expect(dashboard.loading.value).toBe(false));
    expect(dashboard.projects.value[0]?.error).toContain('/gone: Directory not found');
    expect(dashboard.projects.value[0]?.error).toContain('/restricted: Permission denied');
    expect(dashboard.cards.value.map(row => row.card.cardId)).toEqual(['healthy']);

    await dashboard.reload('A');
    expect(dashboard.projects.value[0]?.error).toBe('');
    expect(dashboard.cards.value.map(row => row.card.cardId)).toEqual(['healthy']);
    expect(api.listWorkspaceDirectory).toHaveBeenCalledTimes(4);

    api.listMarketCards.mockRejectedValueOnce(new Error('Card list failed'));
    api.listWorkspaceDirectory.mockRejectedValueOnce(new Error('Still offline'));
    await dashboard.reload('A');
    expect(dashboard.projects.value[0]?.error).toContain('Card list failed');
    expect(dashboard.projects.value[0]?.error).toContain('/gone: Still offline');
    expect(dashboard.cards.value.map(row => row.card.cardId)).toEqual(['healthy']);
  } finally {
    missing.resolve({ items: [], truncated: false });
    scope.stop();
  }
});

it.each(['retry', 'host', 'directories', 'removed', 'unmounted'])(
  'discards late directory failures after %s changes the active check',
  async (change) => {
    const pending = Promise.withResolvers<{ items: never[]; truncated: boolean }>();
    const api = directoryApi();
    const projects = ref([{ ...project('A'), hostId: 'one', additionalDirs: ['/extra'] }]);
    const scope = effectScope();
    try {
      const dashboard = scope.run(() => useMarketDashboard(projects, api))!;
      await vi.waitFor(() => expect(dashboard.loading.value).toBe(false));
      api.listWorkspaceDirectory.mockReturnValueOnce(pending.promise);
      const checking = dashboard.reload('A');
      expect(api.listWorkspaceDirectory).toHaveBeenCalledTimes(2);
      if (change === 'retry') await dashboard.reload('A');
      if (change === 'host') projects.value = [{ ...projects.value[0]!, hostId: 'two' }];
      if (change === 'directories') projects.value = [{ ...projects.value[0]!, additionalDirs: ['/replacement'] }];
      if (change === 'removed') projects.value = [];
      if (change === 'unmounted') scope.stop();
      pending.reject(new Error('Old root failed'));
      await checking;
      await vi.waitFor(() => expect(dashboard.loading.value).toBe(false));
      expect(dashboard.projects.value.every(item => item.error === '')).toBe(true);
      expect(dashboard.cards.value.map(row => row.card.cardId)).toEqual(
        change === 'removed' || change === 'unmounted' ? [] : ['healthy'],
      );
      expect(api.listWorkspaceDirectory).toHaveBeenLastCalledWith('A', {
        path: change === 'directories' ? '/replacement' : '/extra', depth: 1,
      });
    } finally {
      pending.resolve({ items: [], truncated: false });
      scope.stop();
    }
  },
);
