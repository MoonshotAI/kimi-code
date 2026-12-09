import { computed, effectScope, onScopeDispose, ref, shallowRef, watch, type EffectScope, type Ref } from 'vue';
import type { AppMarketArtifactKind, AppMarketCard, KimiWebApi } from '@moonshot-ai/app-core/api';
import { getClientApi } from '../client/api';
import { useMarketCards, type MarketApi } from './useMarketCards';

export interface MarketDashboardProject {
  id: string;
  name: string;
  available: boolean;
  hostId?: string;
  additionalDirs?: readonly string[];
}

export interface MarketDashboardProjectState extends MarketDashboardProject {
  loading: boolean;
  error: string;
}

export interface MarketDashboardCard {
  key: string;
  workspaceId: string;
  workspaceName: string;
  card: AppMarketCard;
  refreshing: boolean;
  error: string | undefined;
}

interface ProjectSource {
  hostId: string | undefined;
  rootsKey: string;
  scope: EffectScope;
  data: ReturnType<typeof useMarketCards>;
  directoryErrors: Ref<string[]>;
  directoryLoading: Ref<boolean>;
  reload(): Promise<void>;
}

export function useMarketDashboard(projectList: Readonly<Ref<readonly MarketDashboardProject[]>>, api: MarketApi & Pick<KimiWebApi, 'listWorkspaceDirectory'> = getClientApi()) {
  const sources = shallowRef(new Map<string, ProjectSource>());
  watch(projectList, projects => {
    const previous = sources.value;
    const next = new Map<string, ProjectSource>();
    for (const project of projects) {
      if (!project.available) continue;
      const existing = previous.get(project.id);
      const rootsKey = JSON.stringify(project.additionalDirs ?? []);
      if (existing && existing.hostId === project.hostId && existing.rootsKey === rootsKey) {
        next.set(project.id, existing);
        continue;
      }
      existing?.scope.stop();
      const scope = effectScope(true);
      const source = scope.run(() => {
        const data = useMarketCards(api, ref(project.id));
        const directoryErrors = ref<string[]>([]);
        const directoryLoading = ref(false);
        let sequence = 0;
        onScopeDispose(() => sequence++);
        async function checkDirectories() {
          const version = ++sequence;
          const roots = project.additionalDirs ?? [];
          directoryLoading.value = roots.length > 0;
          const errors = await Promise.all(roots.map(async path => {
            try {
              await api.listWorkspaceDirectory(project.id, { path, depth: 1 });
              return '';
            } catch (cause) {
              return `${path}: ${cause instanceof Error ? cause.message : String(cause)}`;
            }
          }));
          if (version !== sequence) return;
          directoryErrors.value = errors.filter(Boolean);
          directoryLoading.value = false;
        }
        void checkDirectories();
        return {
          data, directoryErrors, directoryLoading,
          async reload() { await Promise.all([data.reload(), checkDirectories()]); },
        };
      })!;
      next.set(project.id, { hostId: project.hostId, rootsKey, scope, ...source });
    }
    for (const [id, source] of previous) {
      if (!next.has(id)) source.scope.stop();
    }
    sources.value = next;
  }, { immediate: true, flush: 'sync' });
  onScopeDispose(() => {
    for (const source of sources.value.values()) source.scope.stop();
    sources.value = new Map();
  });

  const source = (workspaceId: string) => sources.value.get(workspaceId)?.data;
  const projects = computed<MarketDashboardProjectState[]>(() => projectList.value.map(project => {
    const entry = sources.value.get(project.id);
    return {
      ...project,
      loading: !!(entry?.data.loading.value || entry?.directoryLoading.value),
      error: [entry?.data.error.value, ...entry?.directoryErrors.value ?? []].filter(Boolean).join('\n'),
    };
  }));
  const loading = computed(() => projects.value.some(project => project.loading));
  const cards = computed<MarketDashboardCard[]>(() => projectList.value.flatMap(project => {
    const data = source(project.id);
    return data?.cards.value.map(card => ({
      key: JSON.stringify([project.id, card.cardId, project.hostId]),
      workspaceId: project.id,
      workspaceName: project.name,
      card,
      refreshing: data.refreshing.value.has(card.cardId),
      error: data.cardErrors.value[card.cardId],
    })) ?? [];
  }));

  function setCardError(workspaceId: string, cardId: string, error: string): void {
    const data = source(workspaceId);
    if (data) data.cardErrors.value[cardId] = error;
  }

  async function getRun(workspaceId: string, cardId: string, runId: string, signal?: AbortSignal) {
    const data = source(workspaceId);
    if (!data) throw new Error('Workspace unavailable');
    return data.getRun(cardId, runId, signal);
  }

  async function readArtifact(workspaceId: string, cardId: string, runId: string, kind: AppMarketArtifactKind, signal?: AbortSignal) {
    const data = source(workspaceId);
    if (!data) throw new Error('Workspace unavailable');
    return data.readArtifact(cardId, runId, kind, signal);
  }

  return {
    projects, loading, cards, getRun, readArtifact, setCardError,
    cardError: (workspaceId: string, cardId: string) => source(workspaceId)?.cardErrors.value[cardId],
    reload: (workspaceId: string) => sources.value.get(workspaceId)?.reload(),
    refresh: (workspaceId: string, cardId: string) => source(workspaceId)?.refresh(cardId),
    readCard: (workspaceId: string, cardId: string, signal?: AbortSignal) => source(workspaceId)?.readCard(cardId, signal),
  };
}
