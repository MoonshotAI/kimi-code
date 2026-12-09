import { effectScope, nextTick, ref } from 'vue';
import { expect, it, vi } from 'vitest';
import type { AppMarketCard } from '@moonshot-ai/app-core/api';
import { useMarketCards } from '../src/composables/useMarketCards';

it('discards a late workspace list and fixes artifact reads to the selected workspace', async () => {
  const first = Promise.withResolvers<AppMarketCard[]>();
  const api = {
    listMarketCards: vi.fn((id: string) => id === 'A' ? first.promise : Promise.resolve([{ workspaceId: 'B', cardId: 'b' }])),
    getMarketCard: vi.fn(), refreshMarketCard: vi.fn(), getMarketCardRun: vi.fn(), readMarketCardArtifact: vi.fn(),
  };
  const workspace = ref('A');
  const scope = effectScope();
  const cards = scope.run(() => useMarketCards(api, workspace))!;
  workspace.value = 'B';
  await nextTick();
  await Promise.resolve();
  first.resolve([{ workspaceId: 'A', cardId: 'a' }]);
  await first.promise;
  expect(cards.cards.value.map(card => card.cardId)).toEqual(['b']);
  await cards.readArtifact('b', 'success', 'table');
  expect(api.readMarketCardArtifact).toHaveBeenCalledWith('B', 'b', 'success', 'table', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  scope.stop();
});

it('updates only the refreshed row in its original position and ignores a late list snapshot', async () => {
  const rows = ['a', 'b', 'c'].map(cardId => ({ workspaceId: 'ws', cardId }));
  const delayed = Promise.withResolvers<AppMarketCard[]>();
  const accepted = Promise.withResolvers<{ runId: string; card: AppMarketCard }>();
  const api = {
    listMarketCards: vi.fn().mockResolvedValueOnce(rows).mockReturnValueOnce(delayed.promise),
    getMarketCard: vi.fn(), refreshMarketCard: vi.fn(() => accepted.promise), getMarketCardRun: vi.fn(), readMarketCardArtifact: vi.fn(),
  };
  const scope = effectScope();
  const data = scope.run(() => useMarketCards(api, ref('ws')))!;
  await Promise.resolve();
  const refresh = data.refresh('b');
  const list = data.reload();
  await data.refresh('b');
  expect(api.refreshMarketCard).toHaveBeenCalledTimes(1);
  const changed = { ...rows[1]!, integrityError: 'Example failure' };
  accepted.resolve({ runId: 'attempt', card: changed });
  await refresh;
  delayed.resolve(rows);
  await list;
  expect(data.cards.value).toEqual([rows[0], changed, rows[2]]);
  scope.stop();
});

it.each(['running', 'empty'] as const)('keeps the newer list result when an older %s card read finishes late', async state => {
  const single = Promise.withResolvers<AppMarketCard>();
  const row = { workspaceId: 'ws', cardId: 'a' };
  const newer: AppMarketCard = { ...row,
    lastAttempt: { state: 'success', runId: 'latest', requestedDate: '2026-12-08', startedAt: '2026-12-08T16:00:00Z', idempotencyKey: 'request', queryParameters: {} },
    lastSuccess: { runId: 'latest', refreshedAt: '2026-12-08T16:00:01Z', quote: {
      close: '84.60', securityCode: 'EXAMPLE', tradeDate: '2026-12-08', actualSource: 'example source', currency: 'USD', unit: 'share', finalized: true, adjustment: 'unadjusted',
    } },
  };
  const api = { listMarketCards: vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([newer]),
    getMarketCard: vi.fn(() => single.promise), refreshMarketCard: vi.fn(), getMarketCardRun: vi.fn(), readMarketCardArtifact: vi.fn() };
  const scope = effectScope();
  const data = scope.run(() => useMarketCards(api, ref('ws')))!;
  await Promise.resolve();
  const read = data.readCard('a');
  await data.reload();
  single.resolve({ ...row, lastAttempt: { state, runId: 'old', requestedDate: '2026-12-07', startedAt: '', idempotencyKey: '', queryParameters: {} } });
  await read;
  expect(data.cards.value).toEqual([newer]);
  scope.stop();
});

it('keeps a newly discovered card omitted from an earlier list snapshot', async () => {
  const list = Promise.withResolvers<AppMarketCard[]>();
  const row = { workspaceId: 'ws', cardId: 'new' };
  const api = { listMarketCards: vi.fn(() => list.promise), getMarketCard: vi.fn(async () => row),
    refreshMarketCard: vi.fn(), getMarketCardRun: vi.fn(), readMarketCardArtifact: vi.fn() };
  const scope = effectScope();
  const data = scope.run(() => useMarketCards(api, ref('ws')))!;
  await data.readCard('new');
  list.resolve([]);
  await list.promise;
  expect(data.cards.value).toEqual([row]);
  scope.stop();
});
