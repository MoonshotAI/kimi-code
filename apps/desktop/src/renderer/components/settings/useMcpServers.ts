import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  AppMcpManagedServer,
  AppMcpRuntimeEntry,
  AppMcpServerConfigData,
  AppMcpServerConfigInput,
} from '@moonshot-ai/app-core/api';
import { getClientApi } from '@moonshot-ai/app-client/client';
import { workspacesStore } from '@moonshot-ai/app-client/stores';
import {
  applyProbeResult,
  toMcpServerView,
  type McpServerView,
} from './mcpModel';

const RUNTIME_POLL_MS = 4000;

export function useMcpServers(api = getClientApi()) {
  const wsStore = workspacesStore();
  const catalog = ref<readonly AppMcpManagedServer[]>([]);
  const runtime = ref<readonly AppMcpRuntimeEntry[]>([]);
  const probes = ref<Record<string, McpServerView>>({});
  const loading = ref(false);
  const loaded = ref(false);
  const loadError = ref<string | null>(null);
  const busyNames = ref<Record<string, boolean>>({});
  const actionError = ref<string | null>(null);

  const cwd = computed(() => (wsStore.isLocalWorkspace ? wsStore.visibleWorkspace?.root ?? undefined : undefined));
  const isLocal = computed(() => wsStore.isLocalWorkspace);

  const servers = computed<readonly McpServerView[]>(() => {
    const byName = new Map(runtime.value.map((entry) => [entry.name, entry]));
    return catalog.value.map((entry) => {
      const base = toMcpServerView(entry, byName.get(entry.name));
      return probes.value[entry.name] ?? base;
    });
  });

  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let generation = 0;

  function describeError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  async function refreshRuntime(): Promise<void> {
    try {
      const next = await api.listMcpRuntime({ cwd: cwd.value });
      runtime.value = next;
      const settled = new Set(
        next.filter((entry) => entry.status !== 'pending').map((entry) => entry.name),
      );
      if (settled.size > 0) {
        probes.value = Object.fromEntries(
          Object.entries(probes.value).filter(([name]) => !settled.has(name)),
        );
      }
    } catch {}
  }

  async function refresh(): Promise<void> {
    const gen = ++generation;
    loading.value = true;
    loadError.value = null;
    try {
      const [nextCatalog] = await Promise.all([
        api.listMcpServers({ cwd: cwd.value }),
        refreshRuntime(),
      ]);
      if (gen !== generation) return;
      catalog.value = nextCatalog;
      probes.value = {};
      loaded.value = true;
    } catch (error: unknown) {
      if (gen !== generation) return;
      loadError.value = describeError(error);
    } finally {
      if (gen === generation) loading.value = false;
    }
  }

  async function refreshRawForEdit(name?: string): Promise<AppMcpServerConfigData | undefined> {
    if (!name) return undefined;
    const list = await api.listMcpServers({ cwd: cwd.value });
    return list.find((entry) => entry.name === name)?.config;
  }

  function setBusy(name: string, on: boolean): void {
    busyNames.value = { ...busyNames.value, [name]: on };
  }

  async function runMutation(name: string, work: () => Promise<readonly AppMcpManagedServer[]>): Promise<boolean> {
    if (busyNames.value[name]) return false;
    setBusy(name, true);
    actionError.value = null;
    try {
      catalog.value = await work();
      probes.value = {};
      await refreshRuntime();
      return true;
    } catch (error: unknown) {
      actionError.value = describeError(error);
      return false;
    } finally {
      setBusy(name, false);
    }
  }

  async function toggleServer(server: McpServerView, enabled: boolean): Promise<boolean> {
    return runMutation(server.name, () => api.setMcpServerEnabled(server.name, enabled, { cwd: cwd.value }));
  }

  async function addServer(
    server: AppMcpServerConfigInput & { name: string },
    scope: 'user' | 'workspace' = 'user',
  ): Promise<boolean> {
    return runMutation(server.name, () => api.addMcpServer(server, { cwd: cwd.value, scope }));
  }

  async function updateServer(name: string, config: AppMcpServerConfigInput): Promise<boolean> {
    return runMutation(name, () => api.updateMcpServer(name, config, { cwd: cwd.value }));
  }

  async function removeServer(name: string): Promise<boolean> {
    return runMutation(name, () => api.removeMcpServer(name, { cwd: cwd.value }));
  }

  async function reconnectServer(server: McpServerView): Promise<void> {
    if (busyNames.value[server.name]) return;
    setBusy(server.name, true);
    actionError.value = null;
    try {
      const result = await api.reconnectMcpServer(server.name, { cwd: cwd.value });
      probes.value = {
        ...probes.value,
        [server.name]: applyProbeResult(
          servers.value.find((item) => item.name === server.name) ?? server,
          result,
        ),
      };
      await refreshRuntime();
    } catch (error: unknown) {
      actionError.value = describeError(error);
    } finally {
      setBusy(server.name, false);
    }
  }

  async function probeToolsIfNeeded(server: McpServerView): Promise<void> {
    if (!server.enabled || server.status !== 'idle' || busyNames.value[server.name]) return;
    await reconnectServer(server);
  }

  watch(cwd, () => {
    void refresh();
  });

  onMounted(() => {
    void refresh();
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshRuntime();
    }, RUNTIME_POLL_MS);
  });

  onBeforeUnmount(() => {
    if (pollTimer !== null) clearInterval(pollTimer);
  });

  return {
    servers,
    loading,
    loaded,
    loadError,
    actionError,
    busyNames,
    isLocal,
    cwd,
    refresh,
    refreshRawForEdit,
    toggleServer,
    addServer,
    updateServer,
    removeServer,
    reconnectServer,
    probeToolsIfNeeded,
    testServer: (input: Parameters<typeof api.testMcpServer>[0]) => api.testMcpServer(input),
  };
}
