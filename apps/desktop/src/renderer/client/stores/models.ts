
import { getClientApi, getDeviceApi } from '../client/api';
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import type { AppCatalogProvider, AppModel, AppProvider, AppSkill, ReadRequestOptions } from '../../core/api';
import {
  followUiPreferences,
  loadRecentModelEfforts,
  loadRecentModels,
  PROVIDER_PRESETS,
  saveRecentModelEfforts,
  saveRecentModels,
  UI_PREFERENCE_KEYS,
} from '../../core/lib';
import { resolveChatModel } from '../lib/chatGate';
import { clientPinia } from './pinia';

const RECENT_MODELS_HISTORY_LIMIT = 20;

export const useModelsStore = defineStore('kimi.models', () => {
  const models = ref<AppModel[]>([]);
  const recentModelIds = ref<string[]>(loadRecentModels());
  followUiPreferences([UI_PREFERENCE_KEYS.modelsRecentIds], () => {
    recentModelIds.value = loadRecentModels();
  });
  const recentModelEfforts = ref(loadRecentModelEfforts());
  followUiPreferences([UI_PREFERENCE_KEYS.modelsRecentEfforts], () => {
    recentModelEfforts.value = loadRecentModelEfforts();
  });
  const providers = ref<AppProvider[]>([]);

  const skillsBySession = ref<Record<string, AppSkill[]>>({});
  const skillsByWorkspace = ref<Record<string, AppSkill[]>>({});
  const skillsFetchedBySession = ref<Record<string, true>>({});
  const skillsFetchedByWorkspace = ref<Record<string, true>>({});
  type SkillsRequest = { signal?: AbortSignal; promise: Promise<boolean> };
  const skillsFetchInflightSession = new Map<string, SkillsRequest>();
  const skillsFetchInflightWorkspace = new Map<string, SkillsRequest>();

  const draftModel = ref<string | null>(null);

  const defaultModel = ref<string | null>(null);
  const modelsReady = ref(false);

  const activeHostId = ref<string | undefined>(undefined);
  const modelsByHost = ref<Record<string, AppModel[]>>({});
  const defaultModelByHost = ref<Record<string, string | null>>({});
  const providersByHost = ref<Record<string, AppProvider[]>>({});
  const modelsConfigByHost = ref<Record<string, Record<string, unknown> | undefined>>({});
  const activeModels = computed(() =>
    activeHostId.value === undefined ? models.value : modelsByHost.value[activeHostId.value] ?? [],
  );
  const activeDefaultModel = computed(() =>
    activeHostId.value === undefined ? defaultModel.value : defaultModelByHost.value[activeHostId.value] ?? null,
  );
  const activeProviders = computed(() =>
    activeHostId.value === undefined ? providers.value : providersByHost.value[activeHostId.value] ?? [],
  );
  const activeHostModelsConfig = computed(() =>
    activeHostId.value === undefined ? undefined : modelsConfigByHost.value[activeHostId.value],
  );

  const catalogProviders = ref<AppCatalogProvider[]>([]);
  const catalogState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const PRESET_CATALOG_IDS = new Set(
    PROVIDER_PRESETS.flatMap((p) => [p.catalogId, ...(p.catalogIds ?? [])]),
  );

  let catalogLoad: Promise<void> | undefined;

  async function fetchCatalogProviders(): Promise<void> {
    catalogState.value = 'loading';
    try {
      const items = await getClientApi().listCatalogProviders();
      catalogProviders.value = items.filter((e) => PRESET_CATALOG_IDS.has(e.id));
      catalogState.value = 'ready';
    } catch {
      catalogState.value = 'error';
    }
  }

  function loadCatalogProviders(): Promise<void> {
    if (catalogState.value === 'ready') return Promise.resolve();
    catalogLoad ??= fetchCatalogProviders().finally(() => {
      catalogLoad = undefined;
    });
    return catalogLoad;
  }

  const hasModels = computed(() => models.value.length > 0);

  function resolveSendModel(sessionModel?: string | null, opts?: { includeDraft?: boolean }): string | null {
    return resolveChatModel(
      sessionModel,
      opts?.includeDraft === true ? draftModel.value : null,
      activeDefaultModel.value,
      activeModels.value,
    );
  }

  function setActiveHost(hostId: string | undefined): void {
    activeHostId.value = hostId;
  }

  async function loadHostCatalog(hostId: string): Promise<void> {
    const api = getDeviceApi(hostId);
    const [list, config, hostProviders] = await Promise.all([
      api.listModels(),
      api.getConfig(),
      api.listProviders().catch((): AppProvider[] => []),
    ]);
    modelsByHost.value = { ...modelsByHost.value, [hostId]: list };
    defaultModelByHost.value = { ...defaultModelByHost.value, [hostId]: config.defaultModel ?? null };
    providersByHost.value = { ...providersByHost.value, [hostId]: hostProviders };
    modelsConfigByHost.value = { ...modelsConfigByHost.value, [hostId]: config.models };
  }

  function setHostDefaultModel(hostId: string, id: string | null): void {
    defaultModelByHost.value = { ...defaultModelByHost.value, [hostId]: id };
  }

  function removeHosts(hostIds: readonly string[]): void {
    if (hostIds.length === 0) return;
    const removed = new Set(hostIds);
    if (activeHostId.value !== undefined && removed.has(activeHostId.value)) {
      activeHostId.value = undefined;
    }
    let modelsChanged = false;
    const nextModels = { ...modelsByHost.value };
    let defaultsChanged = false;
    const nextDefaults = { ...defaultModelByHost.value };
    for (const hostId of removed) {
      if (Object.prototype.hasOwnProperty.call(nextModels, hostId)) {
        delete nextModels[hostId];
        modelsChanged = true;
      }
      if (Object.prototype.hasOwnProperty.call(nextDefaults, hostId)) {
        delete nextDefaults[hostId];
        defaultsChanged = true;
      }
      delete modelsConfigByHost.value[hostId];
    }
    if (modelsChanged) modelsByHost.value = nextModels;
    if (defaultsChanged) defaultModelByHost.value = nextDefaults;
    if (hostIds.some((hostId) => Object.prototype.hasOwnProperty.call(providersByHost.value, hostId))) {
      providersByHost.value = Object.fromEntries(
        Object.entries(providersByHost.value).filter(([hostId]) => !removed.has(hostId)),
      );
    }
  }

  function setModels(next: AppModel[]): void {
    models.value = next;
  }

  function setProviders(next: AppProvider[]): void {
    providers.value = next;
  }

  function setDraftModel(id: string | null): void {
    draftModel.value = id;
  }

  function setDefaultModel(id: string | null): void {
    defaultModel.value = id;
  }

  function setModelsReady(ready: boolean): void {
    modelsReady.value = ready;
  }

  function setSkillsForSession(sessionId: string, list: AppSkill[]): void {
    skillsBySession.value = { ...skillsBySession.value, [sessionId]: list };
  }

  function setSkillsForWorkspace(workspaceId: string, list: AppSkill[]): void {
    skillsByWorkspace.value = { ...skillsByWorkspace.value, [workspaceId]: list };
  }

  function invalidateSkillsForSession(sessionId: string): void {
    skillsFetchInflightSession.delete(sessionId);
    const cached = { ...skillsBySession.value };
    delete cached[sessionId];
    skillsBySession.value = cached;
    const fetched = { ...skillsFetchedBySession.value };
    delete fetched[sessionId];
    skillsFetchedBySession.value = fetched;
  }

  function invalidateSkillsForWorkspace(workspaceId: string): void {
    skillsFetchInflightWorkspace.delete(workspaceId);
    const cached = { ...skillsByWorkspace.value };
    delete cached[workspaceId];
    skillsByWorkspace.value = cached;
    const fetched = { ...skillsFetchedByWorkspace.value };
    delete fetched[workspaceId];
    skillsFetchedByWorkspace.value = fetched;
  }

  function noteRecentModel(
    modelId: string,
    options: { effort?: string; previousModelId?: string; previousEffort?: string } = {},
  ): void {
    if (!modelId) return;
    const { effort, previousModelId, previousEffort } = options;
    const ids = new Set([modelId]);
    if (previousModelId) ids.add(previousModelId);
    for (const id of recentModelIds.value) ids.add(id);
    recentModelIds.value = [...ids].slice(0, RECENT_MODELS_HISTORY_LIMIT);

    const efforts = { ...recentModelEfforts.value };
    if (previousModelId && previousEffort !== undefined) efforts[previousModelId] = previousEffort;
    if (effort !== undefined) efforts[modelId] = effort;
    recentModelEfforts.value = Object.fromEntries(
      Object.entries(efforts).filter(([id]) => recentModelIds.value.includes(id)),
    );
    saveRecentModels(recentModelIds.value);
    saveRecentModelEfforts(recentModelEfforts.value);
  }

  function loadSkillsForSession(sessionId: string, options?: ReadRequestOptions): Promise<boolean> {
    if (options?.signal?.aborted) return Promise.resolve(false);
    const existing = skillsFetchInflightSession.get(sessionId);
    if (existing && !existing.signal?.aborted && (!existing.signal || existing.signal === options?.signal)) {
      return existing.promise;
    }
    const request: SkillsRequest = { signal: options?.signal, promise: Promise.resolve(false) };
    skillsFetchInflightSession.set(sessionId, request);
    const fetching = { ...skillsFetchedBySession.value };
    delete fetching[sessionId];
    skillsFetchedBySession.value = fetching;
    request.promise = (async (): Promise<boolean> => {
      let cancelled = false;
      try {
        const api = getClientApi();
        const list = await (options === undefined
          ? api.listSkills(sessionId)
          : api.listSkills(sessionId, options));
        if (request.signal?.aborted || skillsFetchInflightSession.get(sessionId) !== request) {
          return false;
        }
        setSkillsForSession(sessionId, list);
        return true;
      } catch (error) {
        cancelled = error instanceof Error && error.name === 'AbortError';
        return false;
      } finally {
        if (skillsFetchInflightSession.get(sessionId) === request) {
          skillsFetchInflightSession.delete(sessionId);
          if (!request.signal?.aborted && !cancelled) {
            skillsFetchedBySession.value = { ...skillsFetchedBySession.value, [sessionId]: true };
          }
        }
      }
    })();
    return request.promise;
  }

  function loadSkillsForWorkspace(workspaceId: string, options?: ReadRequestOptions): Promise<boolean> {
    if (options?.signal?.aborted) return Promise.resolve(false);
    const existing = skillsFetchInflightWorkspace.get(workspaceId);
    if (existing && !existing.signal?.aborted && (!existing.signal || existing.signal === options?.signal)) {
      return existing.promise;
    }
    const request: SkillsRequest = { signal: options?.signal, promise: Promise.resolve(false) };
    skillsFetchInflightWorkspace.set(workspaceId, request);
    const fetching = { ...skillsFetchedByWorkspace.value };
    delete fetching[workspaceId];
    skillsFetchedByWorkspace.value = fetching;
    request.promise = (async (): Promise<boolean> => {
      let cancelled = false;
      try {
        const api = getClientApi();
        const list = await (options === undefined
          ? api.listSkillsForWorkspace(workspaceId)
          : api.listSkillsForWorkspace(workspaceId, options));
        if (request.signal?.aborted || skillsFetchInflightWorkspace.get(workspaceId) !== request) {
          return false;
        }
        setSkillsForWorkspace(workspaceId, list);
        return true;
      } catch (error) {
        cancelled = error instanceof Error && error.name === 'AbortError';
        return false;
      } finally {
        if (skillsFetchInflightWorkspace.get(workspaceId) === request) {
          skillsFetchInflightWorkspace.delete(workspaceId);
          if (!request.signal?.aborted && !cancelled) {
            skillsFetchedByWorkspace.value = { ...skillsFetchedByWorkspace.value, [workspaceId]: true };
          }
        }
      }
    })();
    return request.promise;
  }

  return {
    models,
    recentModelIds,
    recentModelEfforts,
    providers,
    draftModel,
    defaultModel,
    modelsReady,
    hasModels,
    activeHostId,
    activeModels,
    activeDefaultModel,
    activeProviders,
    activeHostModelsConfig,
    setActiveHost,
    loadHostCatalog,
    setHostDefaultModel,
    removeHosts,
    resolveSendModel,
    catalogProviders,
    catalogState,
    loadCatalogProviders,
    skillsBySession,
    skillsByWorkspace,
    skillsFetchedBySession,
    skillsFetchedByWorkspace,
    setModels,
    setProviders,
    setDraftModel,
    setDefaultModel,
    setModelsReady,
    setSkillsForSession,
    setSkillsForWorkspace,
    invalidateSkillsForSession,
    invalidateSkillsForWorkspace,
    noteRecentModel,
    loadSkillsForSession,
    loadSkillsForWorkspace,
  };
});

export function modelsStore() {
  return useModelsStore(clientPinia);
}
