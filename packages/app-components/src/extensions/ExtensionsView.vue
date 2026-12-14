<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Spinner, Tooltip } from '@moonshot-ai/app-ui';
import type { AppMcpEntry, AppSkillEntry } from '@moonshot-ai/app-core/api';
import { isMacosDesktop } from '@moonshot-ai/app-core/lib';
import { mcpEntryKey, useMcpEntries, usePlugins, useSkills, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import { connectEventsIfNeeded, toast } from '@moonshot-ai/app-client/client';
import { track } from '@moonshot-ai/app-client/contracts';
import { workspacesStore } from '@moonshot-ai/app-client/stores';
import ExtensionAddMenu from './ExtensionAddMenu.vue';
import ExtensionListState from './ExtensionListState.vue';
import ExtensionSearchField, { type ExtensionSearchSuggestion } from './ExtensionSearchField.vue';
import ExtensionsScopeMenu from './ExtensionsScopeMenu.vue';
import {
  trackCustomAddResult,
  trackExtensionsScopeSwitch,
  trackMcpAuthResult,
  trackMcpManageAction,
  trackSkillManageAction,
} from './extensionsTelemetry';
import McpEntryDialog from './mcp/McpEntryDialog.vue';
import McpPanel from './mcp/McpPanel.vue';
import AddPluginDialog from './plugins/AddPluginDialog.vue';
import InstalledPlugins from './plugins/InstalledPlugins.vue';
import PluginDetails from './plugins/PluginDetails.vue';
import PluginMarketplace from './plugins/PluginMarketplace.vue';
import { matchesExtensionQuery } from './extensionItemUtils';
import { matchesPluginSearch } from './plugins/pluginPresentation';
import WebBridgeGuideDialog from './plugins/WebBridgeGuideDialog.vue';
import { usePluginCapabilityGuides } from './plugins/usePluginCapabilityGuides';
import { usePluginDetails, type PluginSourceView } from './plugins/usePluginDetails';
import { usePluginRowStates } from './plugins/usePluginRowStates';
import SkillsPanel from './skills/SkillsPanel.vue';

type InstalledKindTab = 'plugins' | 'skills' | 'mcp';

const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true });

const { t, locale } = useI18n();
const {
  state,
  rows,
  installedRows,
  marketplaceRows,
  refresh,
  clearRowErrors,
} = usePlugins({ locale });

const guides = usePluginCapabilityGuides(rows);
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

const { refreshAuthorizations, attentionFor } = usePluginRowStates(installedRows, guides);

const topTab = ref<PluginSourceView>('marketplace');
const installedTab = ref<InstalledKindTab>('plugins');
const marketplaceSearch = ref('');
const pluginsSearch = ref('');
const skillsSearch = ref('');
const mcpSearch = ref('');
const marketplaceDraft = ref('');
const pluginsDraft = ref('');
const skillsDraft = ref('');
const mcpDraft = ref('');
const skillsProjectId = ref<string | null>(null);
const mcpProjectId = ref<string | null>(null);
const selectedProjectId = computed({
  get: () => (installedTab.value === 'mcp' ? mcpProjectId.value : skillsProjectId.value),
  set: (projectId: string | null) => {
    if (installedTab.value === 'mcp') mcpProjectId.value = projectId;
    else skillsProjectId.value = projectId;
  },
});
const addPluginOpen = ref(false);
const mcpDialogOpen = ref(false);
const editingMcpEntry = ref<AppMcpEntry | null>(null);
const refreshing = ref(false);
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

const skills = useSkills({ locale });
const mcp = useMcpEntries();
const localProjects = computed(() =>
  workspacesStore()
    .workspacesView
    .filter((workspace) => workspace.hostId === undefined)
    .map((workspace) => ({ id: workspace.id, name: workspace.name })),
);
const projectNameById = computed(() => new Map(localProjects.value.map((project) => [project.id, project.name])));
const skillsProjectName = computed(() => {
  if (skillsProjectId.value === null) return undefined;
  return projectNameById.value.get(skillsProjectId.value) ?? skillsProjectId.value;
});
const mcpProjectName = computed(() => {
  if (mcpProjectId.value === null) return undefined;
  return projectNameById.value.get(mcpProjectId.value) ?? mcpProjectId.value;
});

const { selectedRow, openDetails, closeDetails, clearDetails } = usePluginDetails({
  activeView: topTab,
  containerRef: pageRef,
  locale,
  onBeforeOpen: () => {
    addPluginOpen.value = false;
    mcpDialogOpen.value = false;
  },
});

const installedSearches = { plugins: pluginsSearch, skills: skillsSearch, mcp: mcpSearch };
const installedDrafts = { plugins: pluginsDraft, skills: skillsDraft, mcp: mcpDraft };
const skillsPanelRef = ref<InstanceType<typeof SkillsPanel> | null>(null);

const activeDraft = computed({
  get: () => (topTab.value === 'marketplace' ? marketplaceDraft.value : installedDrafts[installedTab.value].value),
  set: (value: string) => {
    if (topTab.value === 'marketplace') marketplaceDraft.value = value;
    else installedDrafts[installedTab.value].value = value;
  },
});

const showPluginListState = computed(() => topTab.value === 'marketplace' || installedTab.value === 'plugins');
const showScopeMenu = computed(() => installedTab.value === 'skills' || installedTab.value === 'mcp');

const searchPlaceholder = computed(() => {
  if (topTab.value !== 'installed') return t('extensions.searchPlaceholderPlugins');
  if (installedTab.value === 'skills') return t('extensions.searchPlaceholderSkills');
  if (installedTab.value === 'mcp') return t('extensions.searchPlaceholderMcp');
  return t('extensions.searchPlaceholderPlugins');
});

const pluginIconById = computed(() => {
  const map = new Map<string, string>();
  for (const row of [...marketplaceRows.value, ...installedRows.value]) {
    if (row.iconUrl && !map.has(row.id)) map.set(row.id, row.iconUrl);
  }
  return map;
});

const searchSuggestions = computed<ExtensionSearchSuggestion[]>(() => {
  const query = activeDraft.value.trim().toLocaleLowerCase();
  if (query === '') return [];
  if (topTab.value === 'installed' && installedTab.value === 'skills') {
    return skills.entries.value
      .filter((entry) => matchesExtensionQuery(query, [entry.name, entry.description, entry.plugin?.name]))
      .slice(0, 5)
      .map((entry) => ({
        key: skillsPanelRef.value?.rowKey(entry) ?? entry.path ?? entry.name,
        title: entry.name,
        subtitle: entry.source === 'builtin'
          ? t('extensions.skills.builtin')
          : entry.source === 'plugin'
            ? t('extensions.skills.fromPlugin', { name: entry.plugin?.name ?? '' })
            : t('settings.plugins.custom'),
        icon: 'skill',
        iconUrl: entry.plugin ? pluginIconById.value.get(entry.plugin.id) : undefined,
      }));
  }
  if (topTab.value === 'installed' && installedTab.value === 'mcp') {
    return mcp.entries.value
      .filter((entry) => matchesExtensionQuery(query, [entry.name, entry.summary, entry.plugin?.name]))
      .slice(0, 5)
      .map((entry) => ({
        key: mcpEntryKey(entry),
        title: entry.name,
        subtitle: entry.source === 'plugin'
          ? t('extensions.skills.fromPlugin', { name: entry.plugin?.name ?? '' })
          : entry.managed
            ? t('extensions.mcp.managedByOrg')
            : t('settings.plugins.custom'),
        icon: 'mcp',
        iconUrl: entry.plugin ? pluginIconById.value.get(entry.plugin.id) : undefined,
      }));
  }
  const source = topTab.value === 'marketplace' ? marketplaceRows.value : installedRows.value;
  return source
    .filter((row) => matchesPluginSearch(row, query))
    .slice(0, 5)
    .map((row) => ({
      key: row.id,
      title: row.displayName,
      subtitle: pluginSuggestionSubtitle(row),
      icon: 'plugin',
      iconUrl: row.iconUrl,
    }));
});

function pluginSuggestionSubtitle(row: PluginViewModel): string {
  if (topTab.value === 'marketplace') {
    if (row.installedPlugin !== undefined) return t('extensions.installedBadge');
    return row.official ? t('settings.plugins.official') : t('settings.plugins.curated');
  }
  return row.installedPlugin?.origin === 'custom' ? t('settings.plugins.custom') : t('settings.plugins.marketplaceGroup');
}

function commitSearch(): void {
  if (topTab.value === 'marketplace') marketplaceSearch.value = activeDraft.value;
  else installedSearches[installedTab.value].value = activeDraft.value;
}

function clearSearch(): void {
  if (topTab.value === 'marketplace') marketplaceSearch.value = '';
  else installedSearches[installedTab.value].value = '';
}

function onSearchSelect(key: string): void {
  if (topTab.value === 'installed' && installedTab.value === 'skills') {
    const entry = skills.entries.value.find((item) => skillsPanelRef.value?.rowKey(item) === key);
    if (entry !== undefined) skillsPanelRef.value?.openDetails(entry);
    return;
  }
  if (topTab.value === 'installed' && installedTab.value === 'mcp') {
    const entry = mcp.entries.value.find((item) => mcpEntryKey(item) === key);
    if (entry === undefined) return;
    if (entry.source === 'custom' && entry.editable) openEditMcp(entry);
    else if (entry.plugin !== undefined) openPluginById(entry.plugin.id);
    return;
  }
  const source = topTab.value === 'marketplace' ? marketplaceRows.value : installedRows.value;
  const row = source.find((item) => item.id === key);
  if (row !== undefined) void openDetails(row);
}

function onAddSelect(kind: 'plugin' | 'mcp'): void {
  if (kind === 'mcp') {
    editingMcpEntry.value = null;
    mcpDialogOpen.value = true;
    return;
  }
  addPluginOpen.value = true;
}

let loadedOnce = false;
let skillsLoadedOnce = false;
let mcpLoadedOnce = false;

function ensureSkillsLoaded(): void {
  if (skillsLoadedOnce) return;
  skillsLoadedOnce = true;
  void skills.refresh(skillsProjectId.value);
}

async function refreshMcpList(projectId: string | null): Promise<void> {
  await mcp.refresh(projectId);
  if (mcp.error.value !== null && props.active && topTab.value === 'installed' && installedTab.value === 'mcp') {
    showRefreshFailureToast();
  }
}

function ensureMcpLoaded(): void {
  if (mcpLoadedOnce) return;
  mcpLoadedOnce = true;
  void refreshMcpList(mcpProjectId.value);
}

function refreshCurrentInstalledTab(): void {
  if (installedTab.value === 'plugins') void refreshAuthorizations();
  else if (installedTab.value === 'skills') void skills.refresh(skillsProjectId.value);
  else void refreshMcpList(mcpProjectId.value);
}

watch(
  () => props.active,
  (isActive) => {
    if (!isActive) return;
    if (!loadedOnce) {
      loadedOnce = true;
      clearRowErrors();
      connectEventsIfNeeded();
      void refresh(true).then(() => {
        if (topTab.value !== 'installed') return;
        ensureSkillsLoaded();
        if (installedTab.value === 'mcp') ensureMcpLoaded();
        if (installedTab.value === 'plugins') void refreshAuthorizations();
      });
    } else if (topTab.value === 'installed') {
      refreshCurrentInstalledTab();
    }
  },
  { immediate: true },
);

watch(topTab, (tab) => {
  if (tab !== 'installed') return;
  ensureSkillsLoaded();
  if (installedTab.value === 'mcp') ensureMcpLoaded();
  if (installedTab.value === 'plugins') void refreshAuthorizations();
});

watch(skillsProjectId, (projectId, previous) => {
  if (previous === undefined) return;
  trackExtensionsScopeSwitch(projectId === null ? 'global' : 'project');
  if (skillsLoadedOnce) void skills.refresh(projectId);
});

watch(mcpProjectId, (projectId, previous) => {
  if (previous === undefined) return;
  trackExtensionsScopeSwitch(projectId === null ? 'global' : 'project');
  if (mcpLoadedOnce) void refreshMcpList(projectId);
});

watch(installedTab, (tab) => {
  if (tab === 'skills') {
    if (skillsLoadedOnce) void skills.refresh(skillsProjectId.value);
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
    if (skillsLoadedOnce) void skills.refresh(skillsProjectId.value);
    if (mcpLoadedOnce) void refreshMcpList(mcpProjectId.value);
  },
);

function selectTopTab(tab: PluginSourceView): void {
  if (topTab.value === tab) return;
  topTab.value = tab;
  track('extensions_tab_switch', { tab });
}

function selectInstalledTab(tab: InstalledKindTab): void {
  if (installedTab.value === tab) return;
  installedTab.value = tab;
  track('extensions_tab_switch', { tab: `installed_${tab}` });
}

function showRefreshFailureToast(): void {
  toast({
    layout: 'bar',
    mode: 'replace',
    variant: 'danger',
    title: t('extensions.refreshFailed'),
    duration: 5_000,
    actions: [
      {
        label: t('extensions.retry'),
        onClick: ({ dismiss }) => {
          dismiss();
          void onRefresh();
        },
      },
    ],
  });
}

async function onRefresh(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    let failed = false;
    if (topTab.value === 'installed' && installedTab.value === 'mcp') {
      await mcp.refresh(mcpProjectId.value);
      failed = mcp.error.value !== null;
    } else if (topTab.value === 'installed' && installedTab.value === 'skills') {
      await skills.refresh(skillsProjectId.value);
      failed = skills.error.value !== null;
    } else {
      await refresh(true);
      if (topTab.value === 'installed') await refreshAuthorizations();
      failed = (state.error ?? state.catalogError ?? (state.capabilitiesLoadFailed ? t('settings.plugins.catalogUnavailable') : null)) !== null;
    }
    if (failed) {
      showRefreshFailureToast();
      return;
    }
    toast({
      layout: 'bar',
      mode: 'replace',
      variant: 'success',
      title: t('extensions.refreshSucceeded'),
      duration: 3_000,
    });
  } catch {
    showRefreshFailureToast();
  } finally {
    refreshing.value = false;
  }
}

async function onSkillToggle(entry: AppSkillEntry, enabled: boolean): Promise<void> {
  const ok = await skills.setEnabled(entry, enabled);
  if (ok) {
    trackSkillManageAction(entry.scope, enabled ? 'enable' : 'disable');
    return;
  }
  toast({
    mode: 'replace',
    variant: 'danger',
    title: t('extensions.skills.updateFailed'),
    message: entry.path !== undefined ? skills.rowErrors[entry.path] : undefined,
    duration: 5_000,
  });
}

async function onSkillDelete(entry: AppSkillEntry): Promise<void> {
  const ok = await skills.remove(entry);
  if (ok) {
    trackSkillManageAction(entry.scope, 'delete');
    toast({
      layout: 'bar',
      mode: 'replace',
      variant: 'success',
      title: t('extensions.deleteSucceeded'),
      duration: 3_000,
    });
    return;
  }
  toast({
    mode: 'replace',
    variant: 'danger',
    title: t('extensions.deleteFailed'),
    message: entry.path !== undefined ? skills.rowErrors[entry.path] : undefined,
    duration: 5_000,
  });
}

function openEditMcp(entry: AppMcpEntry): void {
  editingMcpEntry.value = entry;
  mcpDialogOpen.value = true;
}

async function onMcpToggle(entry: AppMcpEntry, enabled: boolean): Promise<void> {
  const ok = await mcp.setEnabled(entry, enabled);
  if (ok) {
    trackMcpManageAction(entry.scope, enabled ? 'enable' : 'disable');
    return;
  }
  toast({
    mode: 'replace',
    variant: 'danger',
    title: t('extensions.mcp.updateFailed'),
    message: mcp.rowErrors[mcpEntryKey(entry)],
    duration: 5_000,
  });
}

async function onMcpDelete(entry: AppMcpEntry): Promise<void> {
  const ok = await mcp.remove(entry);
  if (ok) {
    if (editingMcpEntry.value !== null && mcpEntryKey(editingMcpEntry.value) === mcpEntryKey(entry)) {
      mcpDialogOpen.value = false;
      editingMcpEntry.value = null;
    }
    trackMcpManageAction(entry.scope, 'delete');
    toast({
      layout: 'bar',
      mode: 'replace',
      variant: 'success',
      title: t('extensions.deleteSucceeded'),
      duration: 3_000,
    });
    return;
  }
  toast({
    mode: 'replace',
    variant: 'danger',
    title: t('extensions.deleteFailed'),
    message: mcp.rowErrors[mcpEntryKey(entry)],
    duration: 5_000,
  });
}

async function onMcpSaved(mode: 'create' | 'update'): Promise<void> {
  mcpDialogOpen.value = false;
  if (mode === 'create') {
    trackCustomAddResult('mcp', 'success');
    if (mcpProjectId.value !== null) mcpProjectId.value = null;
  } else {
    trackMcpManageAction(editingMcpEntry.value?.scope ?? 'global', 'edit');
  }
  await mcp.refresh(mcpProjectId.value);
  toast({
    layout: 'bar',
    mode: 'replace',
    variant: 'success',
    title: t('extensions.mcp.saved'),
    duration: 3_000,
  });
}

function openPluginById(pluginId: string): void {
  const row = installedRows.value.find((item) => item.installedPlugin?.id === pluginId);
  if (row === undefined) return;
  if (topTab.value !== 'installed') topTab.value = 'installed';
  void openDetails(row);
}

function onPluginAdded(): void {
  addPluginOpen.value = false;
  clearDetails();
  if (topTab.value !== 'installed') selectTopTab('installed');
  toast({
    layout: 'bar',
    mode: 'replace',
    variant: 'success',
    title: t('extensions.installSucceeded'),
    duration: 3_000,
  });
}
</script>

<template>
  <section class="con ext-page" :class="{ 'macos-desktop': isMacosDesktop }" @keydown.esc="selectedRow && closeDetails()">
    <header class="ext-topbar" aria-hidden="true" />

    <div v-if="selectedRow" ref="pageRef" class="ext-body ext-body--details">
      <div class="ext-container ext-container--fixed ext-details__fixed">
        <header class="plugin-details__header">
          <button
            type="button"
            class="plugin-details__back"
            :aria-label="t('settings.plugins.back')"
            @click="closeDetails"
          >
            <Icon name="chevron-left" size="sm" />
            <span>{{ t('extensions.title') }}</span>
          </button>
          <h3 class="plugin-details__title">
            <span class="plugin-details__sep">{{ ' / ' }}</span>
            <button type="button" class="plugin-details__crumb" @click="closeDetails">
              {{ topTab === 'installed' ? t('extensions.installed') : t('extensions.marketplace') }}
            </button>
            <span class="plugin-details__sep">{{ ' / ' }}</span>
            <span class="plugin-details__current">{{ selectedRow.displayName }}</span>
          </h3>
        </header>
      </div>
      <div class="ext-scroll" :class="{ scrolling }" @scroll="onPageScroll">
        <div class="ext-container ext-container--list ext-container--details">
          <PluginDetails
            :row="selectedRow"
            :source-view="topTab"
            :cu-permission-waiting="cuPermissionWaiting"
            @installed="onPluginInstalled"
            @open-webbridge-guide="openWebBridgeGuide('detail')"
            @request-cu-permissions="guides.requestCuPermissionsFromDetail"
          />
        </div>
      </div>
    </div>

    <div v-else ref="pageRef" class="ext-body" :class="{ scrolling }" @scroll="onPageScroll">
      <div class="ext-fixed">
        <div class="ext-container ext-container--fixed">
          <div class="ext-header">
            <div class="ext-page-tabs" role="tablist" :aria-label="t('extensions.title')">
              <button
                type="button"
                role="tab"
                class="ext-page-tab"
                :class="{ 'is-active': topTab === 'marketplace' }"
                :aria-selected="topTab === 'marketplace'"
                @click="selectTopTab('marketplace')"
              >
                {{ t('extensions.marketplace') }}
              </button>
              <button
                type="button"
                role="tab"
                class="ext-page-tab"
                :class="{ 'is-active': topTab === 'installed' }"
                :aria-selected="topTab === 'installed'"
                @click="selectTopTab('installed')"
              >
                {{ t('extensions.installed') }}
              </button>
            </div>
            <Tooltip :text="t('extensions.refresh')">
              <IconButton
                class="ext-header__refresh"
                size="sm"
                :label="t('extensions.refresh')"
                :disabled="refreshing"
                @click="onRefresh"
              >
                <Spinner v-if="refreshing" size="sm" />
                <Icon v-else name="refresh" />
              </IconButton>
            </Tooltip>
          </div>

          <div class="ext-toolbar">
            <ExtensionSearchField
              v-model="activeDraft"
              :placeholder="searchPlaceholder"
              :suggestions="searchSuggestions"
              @submit="commitSearch"
              @select="onSearchSelect"
              @clear="clearSearch"
            />
            <ExtensionAddMenu
              :mode="topTab === 'marketplace'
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
            <div class="ext-kind-tabs" role="tablist" :aria-label="t('extensions.installed')">
              <button
                type="button"
                role="tab"
                class="ext-kind-tab"
                :class="{ 'is-active': installedTab === 'plugins' }"
                :aria-selected="installedTab === 'plugins'"
                @click="selectInstalledTab('plugins')"
              >
                {{ t('extensions.tabPlugins') }}
              </button>
              <button
                type="button"
                role="tab"
                class="ext-kind-tab"
                :class="{ 'is-active': installedTab === 'skills' }"
                :aria-selected="installedTab === 'skills'"
                @click="selectInstalledTab('skills')"
              >
                {{ t('extensions.tabSkills') }}
              </button>
              <button
                type="button"
                role="tab"
                class="ext-kind-tab"
                :class="{ 'is-active': installedTab === 'mcp' }"
                :aria-selected="installedTab === 'mcp'"
                @click="selectInstalledTab('mcp')"
              >
                {{ t('extensions.tabMcp') }}
              </button>
            </div>
            <ExtensionsScopeMenu
              v-if="showScopeMenu"
              v-model="selectedProjectId"
              :projects="localProjects"
            />
          </div>
        </div>
      </div>

      <div class="ext-scroll ext-scroll--list">
        <div class="ext-container ext-container--list">
          <ExtensionListState
            v-if="showPluginListState"
            :loading="state.loading"
            :loaded="topTab === 'marketplace' ? state.catalogLoaded : state.loaded"
            :error="topTab === 'marketplace' ? (state.catalogError ?? state.error) : state.error"
            :error-title="topTab === 'marketplace' ? t('extensions.marketplaceUnavailableTitle') : t('extensions.loadFailedTitle')"
            :error-hint="topTab === 'marketplace' ? t('extensions.marketplaceUnavailableHint') : undefined"
            @retry="onRefresh"
          >
            <PluginMarketplace
              v-if="topTab === 'marketplace'"
              layout="grid"
              :search="marketplaceSearch"
              @details="openDetails"
              @installed="onPluginInstalled"
            />
            <InstalledPlugins
              v-else
              layout="flat"
              :search="pluginsSearch"
              :attention-for="attentionFor"
              @details="openDetails"
              @browse-marketplace="selectTopTab('marketplace')"
              @add-plugin="addPluginOpen = true"
            />
          </ExtensionListState>

          <SkillsPanel
            v-else-if="installedTab === 'skills'"
            ref="skillsPanelRef"
            :search="skillsSearch"
            :groups="skills.groups.value"
            :loading="skills.loading.value"
            :loaded="skills.loaded.value"
            :error="skills.error.value"
            :busy="skills.busy"
            :custom-title="skillsProjectName"
            :project-name-of="(id) => (id !== undefined ? projectNameById.get(id) : undefined)"
            :can-manage-plugin="(entry) => entry.plugin !== undefined && skills.isPluginInstalled(entry.plugin.id) !== undefined"
            @toggle="onSkillToggle"
            @delete="onSkillDelete"
            @manage-plugin="openPluginById"
            @retry="skills.refresh(skillsProjectId)"
          />

          <McpPanel
            v-else
            :search="mcpSearch"
            :groups="mcp.groups.value"
            :loading="mcp.loading.value"
            :loaded="mcp.loaded.value"
            :error="mcp.error.value"
            :busy="mcp.busy"
            :custom-title="mcpProjectName"
            :project-name-of="(id) => (id !== undefined ? projectNameById.get(id) : undefined)"
            @add="onAddSelect('mcp')"
            @edit="openEditMcp"
            @toggle="onMcpToggle"
            @delete="onMcpDelete"
            @manage-plugin="openPluginById"
            @authorized="trackMcpAuthResult"
            @retry="refreshMcpList(mcpProjectId)"
          />
        </div>
      </div>
    </div>

    <AddPluginDialog
      :open="addPluginOpen"
      @close="addPluginOpen = false"
      @installed="onPluginAdded"
    />

    <McpEntryDialog
      :open="mcpDialogOpen"
      :entry="editingMcpEntry"
      :delete-busy="editingMcpEntry !== null && mcp.busy[mcpEntryKey(editingMcpEntry)] === true"
      @close="mcpDialogOpen = false"
      @saved="onMcpSaved"
      @delete="onMcpDelete"
      @failed="(detail) => editingMcpEntry === null && trackCustomAddResult('mcp', 'failed', detail)"
    />

    <WebBridgeGuideDialog
      :open="webBridgeGuideOpen"
      :checking="webBridgeChecking"
      @later="closeWebBridgeGuideLater"
      @done="confirmWebBridgeGuideDone"
      @select-browser="selectWebBridgeBrowser"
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

.ext-container--fixed {
  padding-bottom: 0;
}

.ext-container--list {
  gap: 0;
  padding-top: 0;
}

.ext-body--details {
  overflow: hidden;
}

.ext-details__fixed {
  flex: none;
  padding-bottom: 0;
}

.ext-container--details {
  padding-top: 24px;
}

.plugin-details__header {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
}

.plugin-details__back,
.plugin-details__crumb {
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

.plugin-details__back:hover,
.plugin-details__crumb:hover {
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
  height: 26px;
  margin-bottom: 8px;
}

.ext-header .ext-header__refresh :deep(svg) {
  width: 18px;
  height: 18px;
}

.ext-page-tabs {
  display: flex;
  align-items: center;
  gap: 20px;
}

.ext-page-tab {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: 24px;
  cursor: pointer;
}

.ext-page-tab.is-active {
  color: var(--color-text);
}

.ext-page-tab:hover:not(.is-active) {
  color: var(--color-text-muted);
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

.ext-page :deep(:is(button, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"]):focus-visible) {
  outline: none;
  box-shadow: none;
}
</style>
