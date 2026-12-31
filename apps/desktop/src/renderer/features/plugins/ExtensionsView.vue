<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, PageTabs, RefreshIconButton } from '../../ui';
import type { AppSkillEntry } from '../../core/api';
import { doesPluginHavePendingApproval, hasDeclaredPluginUiPermissions, isMacosDesktop } from '../../core/lib';
import {
  ensurePluginSandboxBooted,
  reloadPluginSandbox,
  reportPluginSandboxCrash,
  useUiPlugins,
  type UiPluginMarketplacePageEntry,
} from '../../client/plugins';
import {
  CUSTOM_INSTALL_ROW_ID,
  classifyPluginFailure,
  classifyPluginSourceType,
  mcpEntryKey,
  trackExtensionManageCustomAddFinished,
  trackExtensionManageOverwriteDialog,
  useMcpEntries,
  usePlugins,
  useSkills,
  useWorkspaceViews,
  type PluginViewModel,
  pluginOriginOf,
  pluginTargetId,
  trackExtensionManageCustomAddView,
  trackExtensionManageDetailViewed,
  skillEntryKey,
  skillOverrideHint,
  usePluginCapabilityGuides,
  usePluginDetails,
  isCustomMarketplaceTab,
  type CustomMarketplaceTabKey,
  type PluginSourceView,
  usePluginRowStates,
  showSuccessToast,
  useExtensionsPageData,
  type InstalledKindTab,
  usePluginsSearch,
  useSkillActions,
  useMcpPanelActions,
  useMcpAuthorization,
  useSectionExpansion,
  clearMarketplaceFocus,
  clearPluginsInstalledListFocus,
  getRequestedMarketplaceFocus,
  getRequestedPluginDetailsFocus,
  getRequestedPluginsInstalledListFocus,
  requestPluginDetailsFocus,
  useKimiConnection,
} from '../../client/composables';
import ConfirmDialog from '../dialogs/ConfirmDialog.vue';
import AddMenu from './AddMenu.vue';
import ListState from './ListState.vue';
import SearchField from './SearchField.vue';
import PluginsScopeMenu from './PluginsScopeMenu.vue';
import McpEntryDialog from './mcp/McpEntryDialog.vue';
import McpPanel from './mcp/McpPanel.vue';
import AddPluginDialog, { type CustomPluginConfirmRequest } from './AddPluginDialog.vue';
import InstalledPlugins from './InstalledPlugins.vue';
import PluginDetails from './PluginDetails.vue';
import PluginMarketplace from './PluginMarketplace.vue';
import PluginPermissionDialog from './PluginPermissionDialog.vue';
import PluginSandboxStatusGate from './PluginSandboxStatusGate.vue';
import { describeCustomPluginInstallError } from './pluginErrorMessage';
import { extractExtraCapabilitiesFromPreview } from './pluginUiPermissions';
import WebBridgeGuideDialog from './WebBridgeGuideDialog.vue';
import SkillDetailsView from './skills/SkillDetailsView.vue';
import SkillsPanel from './skills/SkillsPanel.vue';

const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true });

const { t, locale } = useI18n();
const active = toRef(props, 'active');
const pluginsExpansion = useSectionExpansion(active);
const skillsExpansion = useSectionExpansion(active);
const mcpExpansion = useSectionExpansion(active);
const plugins = usePlugins({ locale });
const { state, installedRows, marketplaceRows, customMarketplaceGroups } = plugins;

const guides = usePluginCapabilityGuides(plugins.rows, plugins);
const {
  webBridgeGuideOpen,
  webBridgeChecking,
  cuPermissionWaiting,
  onPluginInstalled,
  openWebBridgeGuide,
  closeWebBridgeGuideLater,
  confirmWebBridgeGuideDone,
  selectWebBridgeBrowser,
} = guides;

const authorization = useMcpAuthorization();
const { refreshAuthorizations, attentionFor } = usePluginRowStates(installedRows, guides, authorization);

const skills = useSkills({ locale });
const mcp = useMcpEntries();
const { workspacesView, visibleWorkspace } = useWorkspaceViews();
const localProjects = computed(() =>
  workspacesView.value
    .filter((workspace) => workspace.hostId === undefined)
    .map((workspace) => ({ id: workspace.id, name: workspace.name })),
);
const projectNameById = computed(() => new Map(localProjects.value.map((project) => [project.id, project.name])));
const projectNameOf = (id: string | undefined): string | undefined =>
  id !== undefined ? projectNameById.value.get(id) : undefined;
const currentProject = computed(() => {
  const workspace = visibleWorkspace.value;
  return workspace !== null && workspace.hostId === undefined
    ? { id: workspace.id, name: workspace.name }
    : null;
});
const currentProjectId = computed(() => currentProject.value?.id ?? null);

const pageRef = ref<HTMLElement | null>(null);
const scrolling = ref(false);
let scrollHideTimer: ReturnType<typeof setTimeout> | null = null;

function onPageScroll(): void {
  scrolling.value = true;
  if (scrollHideTimer) clearTimeout(scrollHideTimer);
  scrollHideTimer = setTimeout(() => {
    scrolling.value = false;
    scrollHideTimer = null;
  }, 900);
}

onBeforeUnmount(() => {
  if (scrollHideTimer) clearTimeout(scrollHideTimer);
});

const addPluginOpen = ref(false);
const pendingCustomInstall = ref<CustomPluginConfirmRequest | null>(null);
const customInstallBusy = computed(
  () => state.busy[plugins.busyKey(CUSTOM_INSTALL_ROW_ID, 'install')] === true,
);
const customInstallError = computed(() =>
  pendingCustomInstall.value === null
    ? undefined
    : describeCustomPluginInstallError(
        state.rowErrors[CUSTOM_INSTALL_ROW_ID],
        pendingCustomInstall.value.source,
        t,
      ),
);
const customConfirmExtra = computed(() =>
  pendingCustomInstall.value === null
    ? undefined
    : extractExtraCapabilitiesFromPreview(
        pendingCustomInstall.value.preview,
        pendingCustomInstall.value.existing,
      ),
);
const customConfirmLabel = computed(() => {
  const req = pendingCustomInstall.value;
  if (!req) return t('settings.plugins.permissionConfirmAction');
  const hasAccess =
    hasDeclaredPluginUiPermissions(req.permissions) || req.trustLevel === 'local-process';
  if (!hasAccess && (req.overwriteWarning || req.overwriteExistingVersion !== false)) {
    return t('settings.plugins.update');
  }
  return t('settings.plugins.permissionConfirmAction');
});
const { connectEventsIfNeeded } = useKimiConnection();

const {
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
} = useExtensionsPageData({
  active,
  plugins,
  skills,
  mcp,
  localProjects,
  currentProjectId,
  refreshAuthorizations,
  connectEvents: connectEventsIfNeeded,
});

const {
  dialogOpen: mcpDialogOpen,
  editingEntry: editingMcpEntry,
  openCreate: openCreateMcp,
  openEdit: openEditMcp,
  closeDialog: closeMcpDialog,
  onToggle: onMcpToggle,
  onDelete: onMcpDelete,
  onAuthorized: onMcpAuthorized,
  onSaved: onMcpSaved,
} = useMcpPanelActions({ mcp, mcpProjectId, currentProjectId });

const mcpProjectScope = computed(() =>
  currentProject.value === null
    ? null
    : { name: currentProject.value.name, serverNames: mcp.projectServerNames.value },
);

const { selectedRow, openDetails, closeDetails, clearDetails } = usePluginDetails({
  activeView: topTab,
  containerRef: pageRef,
  installedRows,
  marketplaceRows,
  customMarketplaceGroups,
  onBeforeOpen: () => {
    addPluginOpen.value = false;
    closeMcpDialog();
  },
});

const pageTabItems = computed(() => [
  { value: 'marketplace', label: t('plugins.marketplace') },
  ...customMarketplaceGroups.value.map((group) => ({ value: group.key, label: group.title })),
  { value: 'installed', label: t('plugins.installed') },
]);

function onSelectTopTab(value: string): void {
  selectTopTab(value as PluginSourceView);
}

const activeCustomMarketplaceGroup = computed(() =>
  isCustomMarketplaceTab(topTab.value)
    ? customMarketplaceGroups.value.find((group) => group.key === topTab.value)
    : undefined,
);

const uiPlugins = useUiPlugins();
const {
  marketplacePages,
  pluginCrashErrors,
  dismissPluginCrashError,
} = uiPlugins;

function bindCustomMarketplaceIframe(key: string, el: unknown): void {
  const nextWin = el instanceof HTMLIFrameElement ? el.contentWindow : null;
  uiPlugins.registerMarketplacePageIframeWindow?.(key, nextWin);
}

function onCustomMarketplaceFrameLoad(
  entry: UiPluginMarketplacePageEntry,
  event: Event,
): void {
  const iframe = event.currentTarget instanceof HTMLIFrameElement ? event.currentTarget : null;
  bindCustomMarketplaceIframe(entry.key, iframe);
}

const activeCustomMarketplacePage = computed<UiPluginMarketplacePageEntry | undefined>(() => {
  const group = activeCustomMarketplaceGroup.value;
  if (!group) return undefined;
  return marketplacePages.value.find(
    (entry) => entry.pluginId === group.pluginId && entry.marketplaceId === group.id,
  );
});

const activeCustomMarketplaceOwnerPlugin = computed(() => {
  const group = activeCustomMarketplaceGroup.value;
  if (!group) return undefined;
  return (
    state.installed.find((plugin) => plugin.id === group.pluginId) ??
    installedRows.value.find((item) => item.installedPlugin?.id === group.pluginId)?.installedPlugin
  );
});

const hasCustomMarketplacePage = computed(() => activeCustomMarketplacePage.value !== undefined);

const customMarketplaceNeedsApproval = computed(() => {
  const page = activeCustomMarketplacePage.value;
  if (!page) return false;
  if (page.needsPermissionApproval) return true;
  const owner = activeCustomMarketplaceOwnerPlugin.value;
  return owner !== undefined && doesPluginHavePendingApproval(owner);
});

const customMarketplaceReloadBusy = computed(() => {
  const pid = activeCustomMarketplacePage.value?.pluginId;
  if (!pid) return false;
  const reloadKey =
    typeof plugins.busyKey === 'function' ? plugins.busyKey(pid, 'reload') : `${pid}:reload`;
  return state.busy[reloadKey] === true;
});

const customMarketplaceCrashMessage = computed<string | null>(() => {
  const pid = activeCustomMarketplacePage.value?.pluginId;
  if (!pid || customMarketplaceNeedsApproval.value) return null;
  return pluginCrashErrors[pid] ?? null;
});

async function onReloadCustomMarketplacePlugin(): Promise<void> {
  const pid = activeCustomMarketplacePage.value?.pluginId;
  if (!pid || customMarketplaceReloadBusy.value) return;
  await reloadPluginSandbox(pid);
}

function onDismissCustomMarketplaceCrash(): void {
  const pid = activeCustomMarketplacePage.value?.pluginId;
  if (!pid) return;
  if (typeof dismissPluginCrashError === 'function') {
    dismissPluginCrashError(pid);
  } else {
    delete pluginCrashErrors[pid];
  }
}

const selectedSkillKey = ref<string | null>(null);
const selectedSkill = computed(() =>
  selectedSkillKey.value === null
    ? undefined
    : skills.entries.value.find((entry) => skillEntryKey(entry) === selectedSkillKey.value),
);

watch(selectedSkill, (skill) => {
  if (selectedSkillKey.value !== null && skill === undefined && skills.loaded.value) {
    selectedSkillKey.value = null;
  }
});

function openSkillDetails(entry: AppSkillEntry): void {
  addPluginOpen.value = false;
  closeMcpDialog();
  clearDetails();
  selectedSkillKey.value = skillEntryKey(entry);
  trackExtensionManageDetailViewed({
    objectType: 'skill',
    targetId: entry.name,
    origin: entry.source === 'builtin' ? 'builtin' : entry.source === 'custom' ? 'custom' : 'marketplace',
    source: 'installed',
  });
}

function openPluginDetails(row: PluginViewModel): void {
  trackExtensionManageDetailViewed({
    objectType: 'plugin',
    targetId: pluginTargetId(row),
    origin: pluginOriginOf(row),
    source: topTab.value === 'installed' ? 'installed' : 'market',
  });
  void openDetails(row);
}

function closeSkillDetails(): void {
  selectedSkillKey.value = null;
}

function openPluginById(pluginId: string): void {
  const row = installedRows.value.find((item) => item.installedPlugin?.id === pluginId);
  if (row === undefined) return;
  showInstalledTab('plugins');
  selectedSkillKey.value = null;
  void openDetails(row);
}

const requestedDetailsId = getRequestedPluginDetailsFocus();
const requestedInstalledList = getRequestedPluginsInstalledListFocus();
const requestedMarketplace = getRequestedMarketplaceFocus();

watch(
  requestedMarketplace,
  (wantMarketplace) => {
    if (!wantMarketplace) return;
    clearMarketplaceFocus();
    addPluginOpen.value = false;
    closeMcpDialog();
    clearDetails();
    selectedSkillKey.value = null;
    selectTopTab('marketplace');
  },
  { immediate: true },
);

watch(
  requestedInstalledList,
  (wantInstalledList) => {
    if (!wantInstalledList) return;
    clearPluginsInstalledListFocus();
    addPluginOpen.value = false;
    closeMcpDialog();
    clearDetails();
    selectedSkillKey.value = null;
    showInstalledTab('plugins');
  },
  { immediate: true },
);

watch(
  [requestedDetailsId, installedRows, marketplaceRows, customMarketplaceGroups, () => state.loaded, () => state.loading],
  ([targetId]) => {
    if (!targetId) return;
    const installedMatch = installedRows.value.find(
      (row) => row.installedPlugin?.id === targetId || (row.installedPlugin !== undefined && row.id === targetId),
    );
    const marketplaceMatch = installedMatch === undefined
      ? marketplaceRows.value.find((row) => row.id === targetId)
      : undefined;
    const customGroupMatch = installedMatch === undefined && marketplaceMatch === undefined
      ? customMarketplaceGroups.value.find((group) => group.rows.some((row) => row.id === targetId))
      : undefined;
    const customRowMatch = customGroupMatch?.rows.find((row) => row.id === targetId);
    const match = installedMatch ?? marketplaceMatch ?? customRowMatch;
    if (match !== undefined) {
      requestPluginDetailsFocus(null);
      addPluginOpen.value = false;
      closeMcpDialog();
      selectedSkillKey.value = null;
      if (installedMatch !== undefined) showInstalledTab('plugins');
      else if (customGroupMatch !== undefined) topTab.value = customGroupMatch.key as CustomMarketplaceTabKey;
      else topTab.value = 'marketplace';
      void openDetails(match);
      return;
    }
    if (state.loaded && !state.loading && (state.catalogLoaded || state.catalogError !== null)) {
      requestPluginDetailsFocus(null);
      clearDetails();
      showInstalledTab('plugins');
    }
  },
  { immediate: true },
);

const {
  deleteTarget: skillDeleteTarget,
  deleteBusy: skillDeleteBusy,
  deleteMessage: skillDeleteMessage,
  openDelete: openSkillDelete,
  closeDelete: closeSkillDelete,
  onToggle: onSkillToggle,
  onDelete: onSkillDelete,
} = useSkillActions({
  skills,
  selectedSkillKey,
  projectNameById,
});

const {
  activeMarketplaceSearch,
  pluginsSearch,
  skillsSearch,
  mcpSearch,
  activeDraft,
  searchPlaceholder,
  searchSuggestions,
  hasMoreSuggestions,
  commitSearch,
  clearSearch,
  resetInstalledSearch,
  onSearchSelect,
} = usePluginsSearch({
  topTab,
  installedTab,
  marketplaceRows,
  customMarketplaceGroups,
  installedRows,
  skillEntries: skills.entries,
  mcpEntries: mcp.entries,
  onOpenSkill: openSkillDetails,
  onEditMcp: openEditMcp,
  onOpenPlugin: openPluginDetails,
  onOpenPluginById: openPluginById,
});

const showCustomMarketplacePage = computed(
  () =>
    isCustomMarketplaceTab(topTab.value) &&
    hasCustomMarketplacePage.value &&
    !customMarketplaceNeedsApproval.value &&
    selectedRow.value === undefined &&
    selectedSkill.value === undefined,
);

watch(
  [active, activeCustomMarketplaceOwnerPlugin, activeCustomMarketplacePage],
  ([isActive, owner, customPage]) => {
    if (!isActive || !owner || customPage !== undefined) return;
    if (Boolean(owner.ui?.main) && !doesPluginHavePendingApproval(owner)) {
      void ensurePluginSandboxBooted(owner.id);
    }
  },
  { immediate: true },
);

const headerRefreshing = computed(
  () => refreshing.value || (showCustomMarketplacePage.value && customMarketplaceReloadBusy.value),
);

async function onHeaderRefresh(): Promise<void> {
  const customPage = showCustomMarketplacePage.value ? activeCustomMarketplacePage.value : undefined;
  if (!customPage) {
    await onRefresh();
    return;
  }
  if (headerRefreshing.value) return;
  await Promise.all([
    plugins
      .refresh(true)
      .then(() => refreshAuthorizations())
      .catch(() => {}),
    reloadPluginSandbox(customPage.pluginId).catch(() => false),
  ]);
  showSuccessToast(t('plugins.refreshSucceeded'));
}

watch(
  () =>
    [
      active.value && showCustomMarketplacePage.value
        ? (activeCustomMarketplacePage.value?.key ?? null)
        : null,
      activeCustomMarketplacePage.value?.frameSrc === undefined,
    ] as const,
  ([key], prev) => {
    const prevKey = prev?.[0] ?? null;
    if (prevKey !== null && prevKey !== key) {
      bindCustomMarketplaceIframe(prevKey, null);
      uiPlugins.teardownMarketplacePageFrame?.(prevKey);
    }
    if (key !== null) {
      uiPlugins.ensureMarketplacePageFrame?.(key);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  const currentKey = activeCustomMarketplacePage.value?.key;
  if (currentKey) {
    bindCustomMarketplaceIframe(currentKey, null);
    uiPlugins.teardownMarketplacePageFrame?.(currentKey);
  }
});

const hasOpenDialog = computed(
  () =>
    addPluginOpen.value ||
    pendingCustomInstall.value !== null ||
    mcpDialogOpen.value ||
    webBridgeGuideOpen.value ||
    skillDeleteTarget.value !== undefined,
);

defineExpose({
  hasOpenDialog,
});

const showPluginListState = computed(() => topTab.value !== 'installed' || installedTab.value === 'plugins');
const showScopeMenu = computed(() => installedTab.value === 'skills' || installedTab.value === 'mcp');
const marketplaceCatalogUnavailable = computed(() =>
  topTab.value === 'marketplace' &&
  state.catalogLoaded &&
  (state.catalogError !== null || state.capabilitiesLoadFailed),
);
const pluginListLoading = computed(() =>
  isCustomMarketplaceTab(topTab.value)
    ? Boolean(state.customMarketplacesLoading)
    : state.loading,
);
const pluginListLoaded = computed(() => {
  if (topTab.value === 'marketplace') return state.catalogLoaded && !marketplaceCatalogUnavailable.value;
  if (isCustomMarketplaceTab(topTab.value)) return state.customMarketplacesLoaded ?? state.loaded;
  return state.loaded;
});
const pluginListErrorMode = computed<'plain' | 'raw'>(() => {
  if (topTab.value !== 'marketplace') return state.errorKind === 'network' ? 'plain' : 'raw';
  if (marketplaceCatalogUnavailable.value) return 'plain';
  return state.catalogErrorKind === 'network' ? 'plain' : 'raw';
});
const pluginListError = computed(() => {
  if (isCustomMarketplaceTab(topTab.value)) return null;
  if (topTab.value !== 'marketplace') return state.error;
  if (marketplaceCatalogUnavailable.value) {
    return state.catalogError ?? t('settings.plugins.catalogUnavailable');
  }
  return state.catalogError ?? state.error;
});
const pluginListErrorTitle = computed(() => {
  if (topTab.value !== 'marketplace') return t('plugins.installedLoadFailed');
  return marketplaceCatalogUnavailable.value
    ? t('plugins.catalogUnavailableTitle')
    : t('plugins.marketplaceLoadFailed');
});
const installedTabLabel = computed(() => {
  const labels: Record<InstalledKindTab, string> = {
    plugins: t('plugins.tabPlugins'),
    skills: t('plugins.tabSkills'),
    mcp: t('plugins.tabMcp'),
  };
  return labels[installedTab.value];
});
const detailsBackLabel = computed(() => {
  if (!selectedRow.value || topTab.value === 'installed') return t('plugins.installed');
  return activeCustomMarketplaceGroup.value?.title ?? t('plugins.marketplace');
});

function onAddSelect(kind: 'plugin' | 'mcp'): void {
  trackExtensionManageCustomAddView(kind, topTab.value !== 'installed' ? 'plus_menu' : 'top_button');
  if (kind === 'mcp') {
    openCreateMcp();
    return;
  }
  addPluginOpen.value = true;
}

function onPluginAdded(name: string): void {
  pendingCustomInstall.value = null;
  addPluginOpen.value = false;
  clearDetails();
  selectTopTab('installed');
  selectInstalledTab('plugins');
  resetInstalledSearch('plugins');
  showSuccessToast(t('plugins.installSucceeded', { name }));
}

function onRequestCustomInstallConfirm(payload: CustomPluginConfirmRequest): void {
  state.rowErrors[CUSTOM_INSTALL_ROW_ID] = undefined;
  if (payload.overwriteExistingVersion !== false) {
    trackExtensionManageOverwriteDialog({ targetType: 'plugin', action: 'view' });
  }
  pendingCustomInstall.value = payload;
}

function onCancelCustomInstallConfirm(): void {
  const req = pendingCustomInstall.value;
  if (req?.overwriteExistingVersion !== false) {
    trackExtensionManageOverwriteDialog({ targetType: 'plugin', action: 'cancel' });
  }
  pendingCustomInstall.value = null;
}

async function onConfirmCustomInstall(payload?: { trustLocalProcess: boolean }): Promise<void> {
  const req = pendingCustomInstall.value;
  if (!req || customInstallBusy.value) return;
  if (req.overwriteExistingVersion !== false) {
    trackExtensionManageOverwriteDialog({ targetType: 'plugin', action: 'confirm' });
  }
  const sourceType = classifyPluginSourceType(req.source);
  const result = await plugins.installSource(req.source, {
    overwrite: true,
    ...(state.uiPluginsEnabled
      ? {
          grantPermissions: true,
          trustLocalProcess:
            req.trustLevel === 'local-process' ? payload?.trustLocalProcess === true : false,
        }
      : {}),
  });
  if (result.status === 'installed') {
    trackExtensionManageCustomAddFinished({ objectType: 'plugin', sourceType, outcome: 'ok' });
    onPluginAdded(result.displayName);
    return;
  }
  trackExtensionManageCustomAddFinished({
    objectType: 'plugin',
    sourceType,
    outcome: 'error',
    attribution: classifyPluginFailure(plugins.lastErrorFor(CUSTOM_INSTALL_ROW_ID)),
  });
}

async function onMcpSavedInView(mode: 'create' | 'update'): Promise<void> {
  await onMcpSaved(mode);
  if (mode !== 'create') return;
  resetInstalledSearch('mcp');
  if (topTab.value === 'installed') return;
  clearDetails();
  selectTopTab('installed');
  selectInstalledTab('mcp');
}
</script>

<template>
  <section
    class="con ext-page"
    :class="{ 'macos-desktop': isMacosDesktop }"
    @keydown.esc="selectedRow ? closeDetails() : selectedSkill && closeSkillDetails()"
  >
    <header class="ext-topbar" aria-hidden="true" />

    <div v-if="selectedRow || selectedSkill" ref="pageRef" class="ext-body ext-body--details">
      <div class="ext-container ext-container--fixed ext-details__fixed">
        <header class="plugin-details__header">
          <button
            type="button"
            class="plugin-details__back"
            :aria-label="t('settings.plugins.back')"
            @click="selectedRow ? closeDetails() : closeSkillDetails()"
          >
            <Icon name="chevron-left" size="sm" />
            <span>{{ detailsBackLabel }}</span>
          </button>
          <h3 class="plugin-details__title">
            <template v-if="selectedSkill || topTab === 'installed'">
              <span class="plugin-details__sep">{{ ' / ' }}</span>
              <span>{{ selectedSkill ? t('plugins.tabSkills') : installedTabLabel }}</span>
            </template>
            <span class="plugin-details__sep">{{ ' / ' }}</span>
            <span class="plugin-details__current">{{ selectedRow ? selectedRow.displayName : selectedSkill?.name }}</span>
          </h3>
        </header>
      </div>
      <div class="ext-scroll" :class="{ scrolling }" @scroll="onPageScroll">
        <div
          class="ext-container ext-container--list ext-container--details"
          :class="{ 'ext-container--skill-details': selectedSkill !== undefined }"
        >
          <PluginDetails
            v-if="selectedRow"
            :row="selectedRow"
            :source-view="topTab"
            :cu-permission-waiting="cuPermissionWaiting"
            @installed="onPluginInstalled"
            @open-webbridge-guide="openWebBridgeGuide('detail')"
            @request-cu-permissions="guides.requestCuPermissionsFromDetail"
          />
          <SkillDetailsView
            v-else-if="selectedSkill"
            :skill="selectedSkill"
            :project-name="projectNameOf(selectedSkill.projectId)"
            :override-hint="skillOverrideHint(selectedSkill, { t, projectNameOf, enabledGlobalNames: skills.enabledGlobalNames.value })"
            :busy="selectedSkill.path !== undefined && skills.busy[selectedSkill.path] === true"
            :list-files="skills.listFiles"
            :read-file="skills.readFile"
            :can-manage-plugin="selectedSkill.plugin !== undefined && skills.isPluginInstalled(selectedSkill.plugin.id) !== undefined"
            @toggle="onSkillToggle(selectedSkill, $event)"
            @delete="openSkillDelete(selectedSkill)"
            @manage-plugin="selectedSkill.plugin !== undefined && openPluginById(selectedSkill.plugin.id)"
          />
        </div>
      </div>
    </div>

    <div
      v-else
      ref="pageRef"
      class="ext-body"
      :class="{ scrolling, 'ext-body--custom-marketplace': showCustomMarketplacePage }"
      @scroll="onPageScroll"
    >
      <div class="ext-container ext-container--title">
        <h1 class="ext-page-title">{{ t('sidebar.extensions') }}</h1>
      </div>
      <div class="ext-fixed">
        <div class="ext-container ext-container--fixed">
          <div class="ext-header">
            <PageTabs
              :model-value="topTab"
              :items="pageTabItems"
              :aria-label="t('plugins.title')"
              @update:model-value="onSelectTopTab"
            />
            <RefreshIconButton
              class="ext-header__refresh"
              size="sm"
              :label="t('plugins.refresh')"
              :tooltip="t('plugins.refresh')"
              :loading="headerRefreshing"
              @click="onHeaderRefresh"
            />
          </div>

          <div v-if="!showCustomMarketplacePage" class="ext-toolbar">
            <SearchField
              v-model="activeDraft"
              :placeholder="searchPlaceholder"
              :suggestions="searchSuggestions"
              :has-more="hasMoreSuggestions"
              :auto-select-first="topTab !== 'installed'"
              @submit="commitSearch"
              @select="onSearchSelect"
              @clear="clearSearch"
            />
            <AddMenu
              :mode="topTab !== 'installed'
                ? 'menu'
                : installedTab === 'plugins'
                  ? 'plugin'
                  : installedTab === 'mcp'
                    ? 'mcp'
                    : 'hidden'"
              @select="onAddSelect"
            />
          </div>

          <div v-if="topTab === 'installed'" class="ext-subbar">
            <div class="ext-kind-tabs" role="tablist" :aria-label="t('plugins.installed')">
              <button
                type="button"
                role="tab"
                class="ext-kind-tab"
                :class="{ 'is-active': installedTab === 'plugins' }"
                :aria-selected="installedTab === 'plugins'"
                @click="selectInstalledTab('plugins')"
              >
                {{ t('plugins.tabPlugins') }}
              </button>
              <button
                type="button"
                role="tab"
                class="ext-kind-tab"
                :class="{ 'is-active': installedTab === 'skills' }"
                :aria-selected="installedTab === 'skills'"
                @click="selectInstalledTab('skills')"
              >
                {{ t('plugins.tabSkills') }}
              </button>
              <button
                type="button"
                role="tab"
                class="ext-kind-tab"
                :class="{ 'is-active': installedTab === 'mcp' }"
                :aria-selected="installedTab === 'mcp'"
                @click="selectInstalledTab('mcp')"
              >
                {{ t('plugins.tabMcp') }}
              </button>
            </div>
            <PluginsScopeMenu
              v-if="showScopeMenu"
              v-model="selectedProjectId"
              :projects="localProjects"
            />
          </div>
        </div>
      </div>

      <div v-if="showCustomMarketplacePage" class="ext-custom-marketplace-body">
        <PluginSandboxStatusGate
          v-if="customMarketplaceCrashMessage"
          :crash-message="customMarketplaceCrashMessage"
          :reload-busy="customMarketplaceReloadBusy"
          test-id-prefix="custom-marketplace"
          dismiss-test-id="custom-marketplace-crash-dismiss-btn"
          @reload="onReloadCustomMarketplacePlugin"
          @dismiss-crash="onDismissCustomMarketplaceCrash"
        />

        <iframe
          v-for="mpPage in activeCustomMarketplacePage &&
          (activeCustomMarketplacePage.resolvedUrl ?? activeCustomMarketplacePage.frameSrc) !==
            undefined
            ? [activeCustomMarketplacePage]
            : []"
          :key="mpPage.frameBootKey ?? `${mpPage.key}:${mpPage.bootNonce}`"
          :ref="(el) => bindCustomMarketplaceIframe(mpPage.key, el)"
          class="ext-custom-marketplace-frame"
          :src="mpPage.resolvedUrl ?? mpPage.frameSrc"
          :sandbox="mpPage.iframeSandbox"
          :allow="mpPage.iframeAllow || undefined"
          :title="mpPage.title"
          :data-plugin-marketplace-frame="mpPage.key"
          data-testid="ext-custom-marketplace-iframe"
          @load="onCustomMarketplaceFrameLoad(mpPage, $event)"
          @error="reportPluginSandboxCrash(mpPage.pluginId, 'Failed to load extension marketplace sandbox frame')"
        />
      </div>

      <div v-else class="ext-scroll ext-scroll--list">
        <div class="ext-container ext-container--list">
          <ListState
            v-if="showPluginListState"
            :loading="pluginListLoading"
            :loaded="pluginListLoaded"
            :error="pluginListError"
            :error-title="pluginListErrorTitle"
            :error-hint="marketplaceCatalogUnavailable ? t('plugins.catalogUnavailableHint') : undefined"
            :error-mode="pluginListErrorMode"
            @retry="onRefresh"
          >
            <PluginMarketplace
              v-if="topTab !== 'installed'"
              layout="grid"
              :custom-group="activeCustomMarketplaceGroup"
              :search="activeMarketplaceSearch"
              :catalog-unavailable="topTab === 'marketplace' && (state.catalogError !== null || state.capabilitiesLoadFailed)"
              :attention-for="attentionFor"
              @details="openPluginDetails"
              @installed="onPluginInstalled"
            />
            <InstalledPlugins
              v-else
              layout="flat"
              :search="pluginsSearch"
              :attention-for="attentionFor"
              :expansion="pluginsExpansion"
              @details="openPluginDetails"
              @browse-marketplace="selectTopTab('marketplace')"
            />
          </ListState>

          <SkillsPanel
            v-else-if="installedTab === 'skills'"
            :search="skillsSearch"
            :groups="skills.groups.value"
            :loading="skills.loading.value"
            :loaded="skills.loaded.value"
            :error="skills.error.value"
            :error-kind="skills.errorKind.value"
            :busy="skills.busy"
            :custom-title="skillsProjectName"
            :project-name-of="projectNameOf"
            :enabled-global-names="skills.enabledGlobalNames.value"
            :can-manage-plugin="(entry) => entry.plugin !== undefined && skills.isPluginInstalled(entry.plugin.id) !== undefined"
            :expansion="skillsExpansion"
            @open-details="openSkillDetails"
            @toggle="onSkillToggle"
            @delete="openSkillDelete"
            @manage-plugin="openPluginById"
            @retry="skills.refresh(skillsProjectId, currentProjectId)"
          />

          <McpPanel
            v-else
            :search="mcpSearch"
            :groups="mcp.groups.value"
            :loading="mcp.loading.value"
            :loaded="mcp.loaded.value"
            :error="mcp.error.value"
            :error-kind="mcp.errorKind.value"
            :busy="mcp.busy"
            :project-id="mcpProjectId"
            :project-name-of="projectNameOf"
            :enabled-global-names="mcp.enabledGlobalNames.value"
            :enabled-project-names="mcp.enabledProjectNames.value"
            :shadow-project-id="mcp.shadowProjectId.value"
            :expansion="mcpExpansion"
            @edit="openEditMcp"
            @toggle="onMcpToggle"
            @delete="onMcpDelete"
            @manage-plugin="openPluginById"
            @authorized="onMcpAuthorized"
            @browse-marketplace="selectTopTab('marketplace')"
            @retry="refreshMcpList(mcpProjectId)"
          />
        </div>
      </div>
    </div>

    <AddPluginDialog
      :open="addPluginOpen"
      :suspended="pendingCustomInstall !== null"
      @close="addPluginOpen = false"
      @installed="onPluginAdded"
      @confirm-install="onRequestCustomInstallConfirm"
    />

    <PluginPermissionDialog
      :open="pendingCustomInstall !== null"
      :plugin-name="pendingCustomInstall?.pluginDisplayName ?? ''"
      :version="pendingCustomInstall?.version"
      :description="pendingCustomInstall?.description"
      :source="pendingCustomInstall?.source"
      :icon-url="pendingCustomInstall?.iconUrl"
      :permissions="pendingCustomInstall?.permissions"
      :ui="pendingCustomInstall?.ui"
      :extra="customConfirmExtra"
      :trust-level="pendingCustomInstall?.trustLevel"
      :overwrite-warning="pendingCustomInstall?.overwriteWarning ?? false"
      :overwrite-existing-version="pendingCustomInstall?.overwriteExistingVersion ?? false"
      :error-text="customInstallError"
      :confirm-label="customConfirmLabel"
      :loading="customInstallBusy"
      @confirm="onConfirmCustomInstall"
      @cancel="onCancelCustomInstallConfirm"
    />

    <McpEntryDialog
      :open="mcpDialogOpen"
      :entry="editingMcpEntry"
      :global-entries="mcp.globalCustomEntries.value"
      :project-scope="mcpProjectScope"
      :delete-busy="editingMcpEntry !== null && mcp.busy[mcpEntryKey(editingMcpEntry)] === true"
      @close="mcpDialogOpen = false"
      @saved="onMcpSavedInView"
      @delete="onMcpDelete"
    />

    <WebBridgeGuideDialog
      :open="webBridgeGuideOpen"
      :checking="webBridgeChecking"
      @later="closeWebBridgeGuideLater"
      @done="confirmWebBridgeGuideDone"
      @select-browser="selectWebBridgeBrowser"
    />

    <ConfirmDialog
      :open="skillDeleteTarget !== undefined"
      :title="t('plugins.skills.deleteConfirmTitle')"
      :message="skillDeleteMessage"
      :confirm-label="t('plugins.delete')"
      :loading="skillDeleteBusy"
      variant="danger"
      size="sm"
      panel-class="ext-dialog"
      initial-focus="cancel"
      @update:open="(open) => { if (!open) closeSkillDelete(); }"
      @confirm="skillDeleteTarget !== undefined && onSkillDelete(skillDeleteTarget)"
      @cancel="closeSkillDelete"
    />
  </section>
</template>

<style scoped>
.ext-page {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-ui);
}

.ext-topbar {
  flex: none;
  height: 48px;
}

.ext-page.macos-desktop .ext-topbar {
  -webkit-app-region: drag;
}

.ext-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.ext-fixed {
  position: sticky;
  top: 0;
  z-index: var(--z-sticky);
  flex: none;
  padding-bottom: 16px;
  background: var(--color-bg);
}

.ext-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.ext-scroll--list {
  flex: none;
  min-height: auto;
  overflow: visible;
}

.ext-body::-webkit-scrollbar,
.ext-scroll::-webkit-scrollbar {
  width: 4px;
}

.ext-body::-webkit-scrollbar-thumb,
.ext-scroll::-webkit-scrollbar-thumb {
  border-radius: var(--radius-full);
  background: transparent;
}

.ext-body.scrolling::-webkit-scrollbar-thumb,
.ext-scroll.scrolling::-webkit-scrollbar-thumb {
  background: var(--color-fill-3);
}

.ext-body.scrolling::-webkit-scrollbar-thumb:hover,
.ext-scroll.scrolling::-webkit-scrollbar-thumb:hover {
  background: var(--color-text-faint);
}

.ext-container {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  max-width: 928px;
  margin: 0 auto;
  padding: 24px 24px 48px;
  box-sizing: border-box;
}

.ext-container--title {
  gap: 0;
  padding-bottom: 0;
}

.ext-page-title {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-xl);
  font-weight: var(--weight-medium);
  line-height: 26px;
}

.ext-container--fixed {
  padding-bottom: 0;
}

.ext-container--list {
  gap: 0;
  padding-top: 0;
}

.ext-body--details,
.ext-body--custom-marketplace {
  overflow: hidden;
}

.ext-custom-marketplace-body {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  width: 100%;
}

.ext-custom-marketplace-frame {
  flex: 1;
  width: 100%;
  height: 100%;
  min-height: 0;
  border: 0;
  display: block;
  box-sizing: border-box;
}

.ext-details__fixed {
  flex: none;
  padding-bottom: 0;
}

.ext-container--details {
  padding-top: 24px;
}

.ext-container--skill-details {
  min-height: 100%;
  padding-bottom: 24px;
}

.plugin-details__header {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
}

.plugin-details__back {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  cursor: pointer;
}

.plugin-details__back:hover {
  color: var(--color-text);
}

.plugin-details__title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  font-weight: var(--weight-regular);
  line-height: 20px;
}

.plugin-details__sep {
  color: var(--color-text-faint);
}

.plugin-details__current {
  overflow: hidden;
  color: var(--color-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 32px;
  margin-bottom: 8px;
}

.ext-header .ext-header__refresh :deep(svg) {
  width: 18px;
  height: 18px;
}

.ext-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
}

.ext-subbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  height: 36px;
}

.ext-kind-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 100%;
}

.ext-kind-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 62px;
  height: 36px;
  padding: 0 12px;
  border: none;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-regular);
  line-height: 20px;
  cursor: pointer;
}

.ext-kind-tab:hover:not(.is-active) {
  color: var(--color-text);
}

.ext-kind-tab.is-active {
  background: var(--color-fill-1);
  color: var(--color-text);
  font-weight: var(--weight-medium);
}

.ext-page :deep(:is(button, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"]):not(:where(.ui-page-tabs__tab)):focus-visible) {
  outline: none;
  box-shadow: none;
}
</style>
