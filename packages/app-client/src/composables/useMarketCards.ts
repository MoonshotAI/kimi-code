import { getClientApi } from '../client/api';
import { v4 as uuid } from 'uuid';
import { onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import type { AppMarketArtifactKind, AppMarketCard, KimiWebApi } from '@moonshot-ai/app-core/api';

export type MarketApi = Pick<KimiWebApi, 'listMarketCards' | 'getMarketCard' | 'refreshMarketCard' | 'getMarketCardRun' | 'readMarketCardArtifact'>;

type WorkspaceRef = Readonly<Ref<string | null | undefined>>;

export function useMarketCards(...args: [workspaceId: WorkspaceRef] | [api: MarketApi, workspaceId: WorkspaceRef]) {
  const [api, workspaceId] = args.length === 2 ? args : [getClientApi(), args[0]] as const;
  const cards = shallowRef<AppMarketCard[]>([]);
  const loading = ref(false);
  const error = ref('');
  const refreshing = ref(new Set<string>());
  const cardErrors = ref<Record<string, string>>({});
  let scope = new AbortController();
  let sequence = 0;
  let listVersion = 0;
  let lastListApplied = 0;
  const cardVersions = new Map<string, number>();
  const completedVersions = new Map<string, number>();

  async function reload(): Promise<void> {
    const workspace = workspaceId.value;
    if (!workspace) return;
    const version = ++sequence;
    listVersion = version;
    const { signal } = scope;
    loading.value = true;
    error.value = '';
    try {
      const result = await api.listMarketCards(workspace, { signal });
      if (!signal.aborted && version === listVersion) {
        lastListApplied = version;
        const current = new Map(cards.value.map(card => [card.cardId, card]));
        const returnedIds = new Set(result.map(card => card.cardId));
        const newer = (id: string) => (completedVersions.get(id) ?? 0) > version;
        cards.value = [
          ...result.map(card => newer(card.cardId) ? current.get(card.cardId) ?? card : card),
          ...cards.value.filter(card => !returnedIds.has(card.cardId) && newer(card.cardId)),
        ];
      }
    } catch (cause) {
      if (!signal.aborted && version === listVersion) error.value = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (!signal.aborted && version === listVersion) loading.value = false;
    }
  }

  async function updateCard(cardId: string, refresh: boolean, cancel?: AbortSignal): Promise<void> {
    const workspace = workspaceId.value;
    if (!workspace || refreshing.value.has(cardId)) return;
    const signal = cancel ? AbortSignal.any([scope.signal, cancel]) : scope.signal;
    const version = ++sequence;
    cardVersions.set(cardId, version);
    delete cardErrors.value[cardId];
    if (refresh) refreshing.value.add(cardId);
    try {
      const card = refresh
        ? (await api.refreshMarketCard(workspace, cardId, { idempotencyKey: uuid() }, { signal })).card
        : await api.getMarketCard(workspace, cardId, { signal });
      if (signal.aborted || cardVersions.get(cardId) !== version || (!refresh && version < lastListApplied)) return;
      completedVersions.set(cardId, refresh ? ++sequence : version);
      const current = cards.value.findIndex(item => item.cardId === cardId);
      cards.value = current === -1 ? [...cards.value, card] : cards.value.with(current, card);
    } catch (cause) {
      if (!signal.aborted && cardVersions.get(cardId) === version && (refresh || version >= lastListApplied)) cardErrors.value[cardId] = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (refresh && !signal.aborted) refreshing.value.delete(cardId);
    }
  }

  function context(signal?: AbortSignal) {
    const workspace = workspaceId.value;
    if (!workspace) throw new Error('Workspace unavailable');
    return { workspace, signal: signal ? AbortSignal.any([scope.signal, signal]) : scope.signal };
  }

  async function getRun(cardId: string, runId: string, signal?: AbortSignal) {
    const request = context(signal);
    const result = await api.getMarketCardRun(request.workspace, cardId, runId, { signal: request.signal });
    request.signal.throwIfAborted();
    return result;
  }

  async function readArtifact(cardId: string, runId: string, kind: AppMarketArtifactKind, signal?: AbortSignal) {
    const request = context(signal);
    const result = await api.readMarketCardArtifact(request.workspace, cardId, runId, kind, { signal: request.signal });
    request.signal.throwIfAborted();
    return result;
  }

  watch(workspaceId, () => {
    scope.abort();
    scope = new AbortController();
    cards.value = [];
    error.value = '';
    loading.value = false;
    refreshing.value.clear();
    cardVersions.clear();
    completedVersions.clear();
    cardErrors.value = {};
    void reload();
  }, { immediate: true, flush: 'sync' });
  onScopeDispose(() => scope.abort());
  return { cards, error, loading, refreshing, cardErrors, reload, getRun, readArtifact,
    refresh: (cardId: string) => updateCard(cardId, true),
    readCard: (cardId: string, cancel?: AbortSignal) => updateCard(cardId, false, cancel),
  };
}
