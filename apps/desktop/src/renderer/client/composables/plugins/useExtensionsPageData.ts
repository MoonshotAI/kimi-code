import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import { useKimiI18n } from '../../../i18n';
import type { usePlugins } from './usePlugins';
import type { useSkills } from '../skills/useSkills';
import type { useMcpEntries } from '../mcp/useMcpEntries';
import { isCustomMarketplaceTab, type PluginSourceView } from './usePluginDetails';
import { useExtensionsNavigation } from './useExtensionsNavigation';
import { trackExtensionManageScopeFiltered, trackExtensionManageTabSwitched } from './pluginsTelemetry';
import { showRetryToast, showSuccessToast } from './retryToast';
import { checkRemotePluginUpdates } from './pluginSourceUpdates';

export type InstalledKindTab = 'plugins' | 'skills' | 'mcp';

export interface LocalProjectOption {
  id: string;
  name: string;
}

export function useExtensionsPageData(options: {
  active: Ref<boolean>;
  plugins: Pick<ReturnType<typeof usePlugins>, 'state' | 'customMarketplaceGroups' | 'refresh' | 'clearRowErrors'> &
    Partial<Pick<ReturnType<typeof usePlugins>, 'refreshInstalledOnly' | 'refreshCustomMarketplaces'>>;
  skills: ReturnType<typeof useSkills>;
  mcp: ReturnType<typeof useMcpEntries>;
  localProjects: ComputedRef<readonly LocalProjectOption[]>;
  currentProjectId: ComputedRef<string | null>;
  refreshAuthorizations: () => Promise<void>;
  connectEvents: () => void;
}) {
  const { active, plugins, skills, mcp, localProjects, currentProjectId, refreshAuthorizations, connectEvents } = options;
  const { state, refresh, clearRowErrors } = plugins;
  const { t } = useKimiI18n();

  const topTab = ref<PluginSourceView>('marketplace');
  const installedTab = ref<InstalledKindTab>('plugins');
  const skillsProjectId = ref<string | null>(null);
  const mcpProjectId = ref<string | null>(null);
  const refreshing = ref(false);

  const selectedProjectId = computed({
    get: () => (installedTab.value === 'mcp' ? mcpProjectId.value : skillsProjectId.value),
    set: (projectId: string | null) => {
      if (installedTab.value === 'mcp') mcpProjectId.value = projectId;
      else skillsProjectId.value = projectId;
    },
  });

  const skillsProjectName = computed(() => {
    if (skillsProjectId.value === null) return undefined;
    const project = localProjects.value.find((item) => item.id === skillsProjectId.value);
    return project?.name ?? skillsProjectId.value;
  });

  let loadedOnce = false;
  let skillsLoadedOnce = false;
  let mcpLoadedOnce = false;

  function showRefreshFailureToast(): void {
    showRetryToast(t('plugins.refreshFailed'), t('plugins.retry'), onRefresh);
  }

  async function onRefresh(): Promise<void> {
    if (refreshing.value) return;
    refreshing.value = true;
    try {
      let failed = false;
      if (topTab.value === 'installed' && installedTab.value === 'mcp') {
        await mcp.refresh(mcpProjectId.value, currentProjectId.value);
        failed = mcp.error.value !== null;
      } else if (topTab.value === 'installed' && installedTab.value === 'skills') {
        await skills.refresh(skillsProjectId.value, currentProjectId.value);
        failed = skills.error.value !== null;
      } else {
        await refresh(true);
        await Promise.all([refreshAuthorizations(), checkRemotePluginUpdates(state)]);
        if (isCustomMarketplaceTab(topTab.value)) {
          const activeGroup = plugins.customMarketplaceGroups.value.find((group) => group.key === topTab.value);
          failed = activeGroup?.error !== undefined;
        } else if (topTab.value === 'installed') {
          failed = state.error !== null;
        } else {
          failed = (state.error ?? state.catalogError ?? (state.capabilitiesLoadFailed ? t('settings.plugins.catalogUnavailable') : null)) !== null;
        }
      }
      if (failed) {
        showRefreshFailureToast();
        return;
      }
      showSuccessToast(t('plugins.refreshSucceeded'));
    } catch {
      showRefreshFailureToast();
    } finally {
      refreshing.value = false;
    }
  }

  function ensureSkillsLoaded(): void {
    if (skillsLoadedOnce) return;
    skillsLoadedOnce = true;
    void skills.refresh(skillsProjectId.value, currentProjectId.value);
  }

  async function refreshMcpList(projectId: string | null): Promise<void> {
    await mcp.refresh(projectId, currentProjectId.value);
    if (mcp.error.value !== null && active.value && topTab.value === 'installed' && installedTab.value === 'mcp') {
      showRefreshFailureToast();
    }
  }

  function ensureMcpLoaded(): void {
    if (mcpLoadedOnce) return;
    mcpLoadedOnce = true;
    void refreshMcpList(mcpProjectId.value);
  }

  function refreshCurrentInstalledTab(): void {
    if (installedTab.value === 'plugins') {
      if (
        state.uiPluginsEnabled &&
        !(state.customMarketplacesLoaded ?? false) &&
        !state.customMarketplacesLoading
      ) {
        void plugins.refreshCustomMarketplaces?.();
      }
      void refreshAuthorizations();
    } else if (installedTab.value === 'skills') {
      void skills.refresh(skillsProjectId.value, currentProjectId.value);
    } else {
      void refreshMcpList(mcpProjectId.value);
    }
  }

  watch(
    active,
    (isActive) => {
      if (!isActive) return;
      if (!loadedOnce) {
        loadedOnce = true;
        clearRowErrors();
        connectEvents();
        if (topTab.value === 'installed' && !state.loaded) {
          void plugins.refreshInstalledOnly?.();
        }
        void refresh(true).then(() => {
          void refreshAuthorizations();
          if (topTab.value !== 'installed') return;
          ensureSkillsLoaded();
          if (installedTab.value === 'mcp') ensureMcpLoaded();
        });
      } else if (topTab.value === 'installed') {
        refreshCurrentInstalledTab();
      }
    },
    { immediate: true },
  );

  watch(
    () => plugins.customMarketplaceGroups.value.map((group) => group.key),
    (keys) => {
      if (isCustomMarketplaceTab(topTab.value) && !keys.includes(topTab.value)) {
        topTab.value = 'marketplace';
      }
    },
  );

  watch(topTab, (tab) => {
    if (tab !== 'installed') return;
    if (!state.loaded && state.loading) {
      void plugins.refreshInstalledOnly?.();
    }
    ensureSkillsLoaded();
    if (installedTab.value === 'mcp') ensureMcpLoaded();
    if (installedTab.value === 'plugins') void refreshAuthorizations();
  });

  const { requestedTab, consumeRequestedTab } = useExtensionsNavigation();
  watch(
    requestedTab,
    (tab) => {
      if (tab === null) return;
      consumeRequestedTab();
      selectTopTab(tab);
      if (tab === 'installed') selectInstalledTab('plugins');
    },
    { immediate: true },
  );

  watch(skillsProjectId, (projectId, previous) => {
    if (previous === undefined) return;
    trackExtensionManageScopeFiltered('skill', projectId === null ? 'global' : 'project');
    if (skillsLoadedOnce) void skills.refresh(projectId, currentProjectId.value);
  });

  watch(mcpProjectId, (projectId, previous) => {
    if (previous === undefined) return;
    trackExtensionManageScopeFiltered('mcp', projectId === null ? 'global' : 'project');
    if (mcpLoadedOnce) void refreshMcpList(projectId);
  });

  watch(currentProjectId, () => {
    if (skillsLoadedOnce && skillsProjectId.value === null) void skills.refresh(null, currentProjectId.value);
    if (mcpLoadedOnce) void refreshMcpList(mcpProjectId.value);
  });

  watch(installedTab, (tab) => {
    if (tab === 'skills') {
      if (skillsLoadedOnce) void skills.refresh(skillsProjectId.value, currentProjectId.value);
      else ensureSkillsLoaded();
    } else if (tab === 'mcp') {
      if (mcpLoadedOnce) void refreshMcpList(mcpProjectId.value);
      else ensureMcpLoaded();
    }
  });

  watch(localProjects, (projects) => {
    if (skillsProjectId.value !== null && !projects.some((project) => project.id === skillsProjectId.value)) {
      skillsProjectId.value = null;
    }
    if (mcpProjectId.value !== null && !projects.some((project) => project.id === mcpProjectId.value)) {
      mcpProjectId.value = null;
    }
  });

  watch(
    () => state.installed.map((plugin) => `${plugin.id}:${plugin.enabled}`).join(','),
    (next, previous) => {
      if (previous === undefined || next === previous) return;
      if (skillsLoadedOnce) void skills.refresh(skillsProjectId.value, currentProjectId.value);
      if (mcpLoadedOnce) void refreshMcpList(mcpProjectId.value);
    },
  );

  function selectTopTab(tab: PluginSourceView): void {
    if (topTab.value === tab) return;
    topTab.value = tab;
    trackExtensionManageTabSwitched('primary', tab === 'installed' ? 'installed' : 'market');
  }

  function selectInstalledTab(tab: InstalledKindTab): void {
    if (installedTab.value === tab) return;
    installedTab.value = tab;
    trackExtensionManageTabSwitched('secondary', tab === 'plugins' ? 'plugin' : tab === 'skills' ? 'skill' : 'mcp');
  }

  function showInstalledTab(tab: InstalledKindTab): void {
    topTab.value = 'installed';
    installedTab.value = tab;
  }

  return {
    topTab,
    installedTab,
    skillsProjectId,
    mcpProjectId,
    selectedProjectId,
    skillsProjectName,
    refreshing,
    selectTopTab,
    selectInstalledTab,
    showInstalledTab,
    onRefresh,
    refreshMcpList,
  };
}
