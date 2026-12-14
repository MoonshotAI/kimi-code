<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Spinner, Tooltip } from '@moonshot-ai/app-ui';
import type { AppSkillEntry } from '@moonshot-ai/app-core/api';
import { isMacosDesktop } from '@moonshot-ai/app-core/lib';
import { usePlugins, useSkills, type PluginViewModel } from '@moonshot-ai/app-client/composables';
import { connectEventsIfNeeded, toast } from '@moonshot-ai/app-client/client';
import { track } from '@moonshot-ai/app-client/contracts';
import { workspacesStore } from '@moonshot-ai/app-client/stores';
import ExtensionAddMenu from './ExtensionAddMenu.vue';
import ExtensionListState from './ExtensionListState.vue';
import ExtensionSearchField, { type ExtensionSearchSuggestion } from './ExtensionSearchField.vue';
import ExtensionsScopeMenu from './ExtensionsScopeMenu.vue';
import { trackExtensionsScopeSwitch, trackSkillManageAction } from './extensionsTelemetry';
import AddPluginDialog from './plugins/AddPluginDialog.vue';
import InstalledPlugins from './plugins/InstalledPlugins.vue';
import PluginDetails from './plugins/PluginDetails.vue';
import PluginMarketplace from './plugins/PluginMarketplace.vue';
import { matchesPluginSearch } from './plugins/pluginPresentation';
import WebBridgeGuideDialog from './plugins/WebBridgeGuideDialog.vue';
import { usePluginCapabilityGuides } from './plugins/usePluginCapabilityGuides';
import { usePluginDetails, type PluginSourceView } from './plugins/usePluginDetails';
import { usePluginRowStates } from './plugins/usePluginRowStates';
import SkillsPanel from './skills/SkillsPanel.vue';

type InstalledKindTab = 'plugins' | 'skills';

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
const marketplaceDraft = ref('');
const pluginsDraft = ref('');
const skillsDraft = ref('');
const selectedProjectId = ref<string | null>(null);
const addPluginOpen = ref(false);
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
const localProjects = computed(() =>
  workspacesStore()
    .workspacesView
    .filter((workspace) => workspace.hostId === undefined)
    .map((workspace) => ({ id: workspace.id, name: workspace.name })),
);
const projectNameById = computed(() => new Map(localProjects.value.map((project) => [project.id, project.name])));

const { selectedRow, openDetails, closeDetails, clearDetails } = usePluginDetails({
  activeView: topTab,
  containerRef: pageRef,
  locale,
  onBeforeOpen: () => {
    addPluginOpen.value = false;
  },
});

const installedSearches = { plugins: pluginsSearch, skills: skillsSearch };
const installedDrafts = { plugins: pluginsDraft, skills: skillsDraft };
const skillsPanelRef = ref<InstanceType<typeof SkillsPanel> | null>(null);

const activeDraft = computed({
  get: () => (topTab.value === 'marketplace' ? marketplaceDraft.value : installedDrafts[installedTab.value].value),
  set: (value: string) => {
    if (topTab.value === 'marketplace') marketplaceDraft.value = value;
    else installedDrafts[installedTab.value].value = value;
  },
});

const showPluginListState = computed(() => topTab.value === 'marketplace' || installedTab.value === 'plugins');

const searchPlaceholder = computed(() =>
  topTab.value === 'installed' && installedTab.value === 'skills'
    ? t('extensions.searchPlaceholderSkills')
    : t('extensions.searchPlaceholderPlugins'),
);

const searchSuggestions = computed<ExtensionSearchSuggestion[]>(() => {
  const query = activeDraft.value.trim().toLocaleLowerCase();
  if (query === '') return [];
  if (topTab.value === 'installed' && installedTab.value === 'skills') {
    return skills.entries.value
      .filter((entry) => [entry.name, entry.description, entry.plugin?.name ?? '']
        .some((value) => value.toLocaleLowerCase().includes(query)))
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
  const source = topTab.value === 'marketplace' ? marketplaceRows.value : installedRows.value;
  const row = source.find((item) => item.id === key);
  if (row !== undefined) void openDetails(row);
}

function onAddSelect(kind: 'plugin' | 'mcp'): void {
  if (kind === 'plugin') addPluginOpen.value = true;
}

let loadedOnce = false;
let skillsLoadedOnce = false;

function ensureSkillsLoaded(): void {
  if (skillsLoadedOnce) return;
  skillsLoadedOnce = true;
  void skills.refresh(selectedProjectId.value);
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
        if (installedTab.value === 'plugins') void refreshAuthorizations();
      });
    } else if (topTab.value === 'installed') {
      if (installedTab.value === 'plugins') void refreshAuthorizations();
      else void skills.refresh(selectedProjectId.value);
    }
  },
  { immediate: true },
);

watch(topTab, (tab) => {
  if (tab !== 'installed') return;
  ensureSkillsLoaded();
  if (installedTab.value === 'plugins') void refreshAuthorizations();
});

watch([selectedProjectId, installedTab], ([projectId, tab], previous) => {
  if (previous !== undefined && previous[0] !== projectId) {
    trackExtensionsScopeSwitch(projectId === null ? 'global' : 'project');
  }
  if (!skillsLoadedOnce) return;
  if (tab === 'skills' || previous?.[0] !== projectId) {
    void skills.refresh(projectId);
  }
});

watch(localProjects, (projects) => {
  if (selectedProjectId.value !== null && !projects.some((project) => project.id === selectedProjectId.value)) {
    selectedProjectId.value = null;
  }
});

watch(
  () => state.installed.map((plugin) => `${plugin.id}:${plugin.enabled}`).join(','),
  (next, previous) => {
    if (skillsLoadedOnce && previous !== undefined && next !== previous) {
      void skills.refresh(selectedProjectId.value);
    }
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

function showFailureToast(failure: string): void {
  toast({
    mode: 'replace',
    variant: 'danger',
    title: t('extensions.refreshFailed'),
    message: failure,
    duration: 5_000,
  });
}

async function onRefresh(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    if (topTab.value === 'installed' && installedTab.value === 'skills') {
      await skills.refresh(selectedProjectId.value);
      if (skills.error.value !== null) showFailureToast(skills.error.value);
      return;
    }
    await refresh(true);
    if (topTab.value === 'installed') await refreshAuthorizations();
    const failure = state.error ?? state.catalogError ?? (state.capabilitiesLoadFailed ? t('settings.plugins.catalogUnavailable') : null);
    if (failure !== null) showFailureToast(failure);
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

    <div v-if="selectedRow" ref="pageRef" class="ext-scroll" :class="{ scrolling }" @scroll="onPageScroll">
      <div class="ext-container">
        <PluginDetails
          :row="selectedRow"
          :source-view="topTab"
          :cu-permission-waiting="cuPermissionWaiting"
          :breadcrumb-root="t('extensions.title')"
          @back="closeDetails"
          @installed="onPluginInstalled"
          @open-webbridge-guide="openWebBridgeGuide('detail')"
          @request-cu-permissions="guides.requestCuPermissionsFromDetail"
        />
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
            <ExtensionAddMenu @select="onAddSelect" />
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
            </div>
            <ExtensionsScopeMenu
              v-if="installedTab === 'skills'"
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
            v-else
            ref="skillsPanelRef"
            :search="skillsSearch"
            :groups="skills.groups.value"
            :loading="skills.loading.value"
            :loaded="skills.loaded.value"
            :error="skills.error.value"
            :busy="skills.busy"
            :project-name-of="(id) => (id !== undefined ? projectNameById.get(id) : undefined)"
            :plugin-disabled="skills.pluginDisabled"
            :can-manage-plugin="(entry) => entry.plugin !== undefined && skills.isPluginInstalled(entry.plugin.id) !== undefined"
            @toggle="onSkillToggle"
            @manage-plugin="openPluginById"
            @retry="skills.refresh(selectedProjectId)"
          />
        </div>
      </div>
    </div>

    <AddPluginDialog
      :open="addPluginOpen"
      @close="addPluginOpen = false"
      @installed="onPluginAdded"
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

.ext-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 26px;
  margin-bottom: 8px;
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
  height: 32px;
  padding: 0 12px;
  border: none;
  border-radius: var(--radius-md);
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
</style>
