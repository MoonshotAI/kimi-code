<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Input, Spinner, Tooltip } from '@moonshot-ai/app-ui';
import type { AppSkillEntry } from '@moonshot-ai/app-core/api';
import { isMacosDesktop } from '@moonshot-ai/app-core/lib';
import { usePlugins, useSkills } from '@moonshot-ai/app-client/composables';
import { connectEventsIfNeeded, toast } from '@moonshot-ai/app-client/client';
import { track } from '@moonshot-ai/app-client/contracts';
import { hostsStore, workspacesStore } from '@moonshot-ai/app-client/stores';
import ExtensionsScopeMenu from './ExtensionsScopeMenu.vue';
import { trackExtensionsScopeSwitch, trackSkillManageAction } from './extensionsTelemetry';
import AddPluginDialog from './plugins/AddPluginDialog.vue';
import InstalledPlugins from './plugins/InstalledPlugins.vue';
import PluginDetails from './plugins/PluginDetails.vue';
import PluginMarketplace from './plugins/PluginMarketplace.vue';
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
const selectedProjectId = ref<string | null>(null);
const addPluginOpen = ref(false);
const refreshing = ref(false);
const pageRef = ref<HTMLElement | null>(null);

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

const activeSearch = computed({
  get: () => {
    if (topTab.value === 'marketplace') return marketplaceSearch.value;
    return installedTab.value === 'skills' ? skillsSearch.value : pluginsSearch.value;
  },
  set: (value: string) => {
    if (topTab.value === 'marketplace') marketplaceSearch.value = value;
    else if (installedTab.value === 'skills') skillsSearch.value = value;
    else pluginsSearch.value = value;
  },
});

const showAddPlugin = computed(() => topTab.value === 'marketplace' || installedTab.value === 'plugins');
const showPluginListState = computed(() => topTab.value === 'marketplace' || installedTab.value === 'plugins');
const installedCount = computed(() => installedRows.value.length);
const skillsCount = computed(() => skills.entries.value.length);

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
  <section class="ext-page" :class="{ 'macos-desktop': isMacosDesktop }" @keydown.esc="selectedRow && closeDetails()">
    <header class="ext-topbar">
      <span class="ext-topbar__title">{{ t('extensions.title') }}</span>
    </header>

    <div ref="pageRef" class="ext-scroll">
      <div class="ext-container">
        <p v-if="hostsStore().hosts.length > 0" class="ext-hint">{{ t('settings.plugins.localOnlyHint') }}</p>

        <PluginDetails
          v-if="selectedRow"
          :row="selectedRow"
          :source-view="topTab"
          :cu-permission-waiting="cuPermissionWaiting"
          :breadcrumb-root="t('extensions.title')"
          @back="closeDetails"
          @installed="onPluginInstalled"
          @open-webbridge-guide="openWebBridgeGuide('detail')"
          @request-cu-permissions="guides.requestCuPermissionsFromDetail"
        />

        <template v-else>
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
            <div class="ext-search">
              <Icon name="search" size="sm" class="ext-search__icon" />
              <Input
                v-model="activeSearch"
                class="ext-search__input"
                :placeholder="t('extensions.searchPlaceholder')"
                :aria-label="t('extensions.searchPlaceholder')"
              />
              <button
                v-if="activeSearch"
                type="button"
                class="ext-search__clear"
                :aria-label="t('extensions.clearSearch')"
                @click="activeSearch = ''"
              >
                <Icon name="close" size="sm" />
              </button>
            </div>
            <Button
              v-if="showAddPlugin"
              variant="primary"
              size="sm"
              class="ext-add-btn"
              @click="addPluginOpen = true"
            >
              <Icon name="plus" size="md" />
              {{ t('extensions.addPlugin') }}
            </Button>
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
                <span v-if="installedCount > 0" class="ext-kind-tab__count">{{ installedCount }}</span>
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
                <span v-if="skills.loaded && skillsCount > 0" class="ext-kind-tab__count">{{ skillsCount }}</span>
              </button>
            </div>
            <ExtensionsScopeMenu
              v-if="installedTab === 'skills'"
              v-model="selectedProjectId"
              :projects="localProjects"
            />
          </div>

          <template v-if="showPluginListState">
            <div v-if="state.loading && !state.loaded" class="ext-state">
              <Spinner size="sm" />
              <span>{{ t('common.loading') }}</span>
            </div>

            <div v-else-if="state.error && !state.loaded" class="ext-state ext-state--error" role="alert">
              <span>{{ state.error }}</span>
              <Button size="sm" variant="secondary" @click="onRefresh">
                {{ t('settings.plugins.retry') }}
              </Button>
            </div>

            <PluginMarketplace
              v-else-if="topTab === 'marketplace'"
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
            />
          </template>

          <SkillsPanel
            v-else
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
        </template>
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
  display: flex;
  align-items: center;
  height: 48px;
  padding: 0 var(--space-6);
  box-sizing: border-box;
}

.ext-page.macos-desktop .ext-topbar {
  -webkit-app-region: drag;
}

.ext-topbar__title {
  color: var(--color-text-faint);
  font-size: var(--text-sm);
}

.ext-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.ext-container {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  max-width: 880px;
  margin: 0 auto;
  padding: 8px 40px 48px;
  box-sizing: border-box;
}

.ext-hint {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
}

.ext-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 32px;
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
  font-size: var(--text-base);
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

.ext-search {
  position: relative;
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-md);
  background: var(--color-hover);
  border: 1px solid transparent;
}

.ext-search:focus-within {
  border-color: var(--color-accent);
  background: var(--color-bg);
}

.ext-search__icon {
  flex: none;
  color: var(--color-text-faint);
  margin-right: 6px;
}

.ext-search__input {
  flex: 1;
  min-width: 0;
}

.ext-search__input :deep(.ui-input) {
  height: 30px;
  padding: 0;
  border: none;
  background: transparent;
  box-shadow: none;
}

.ext-search__input :deep(.ui-input:focus) {
  border: none;
  box-shadow: none;
}

.ext-search__clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-faint);
  cursor: pointer;
}

.ext-search__clear:hover {
  color: var(--color-text);
  background: var(--color-selected);
}

.ext-add-btn {
  flex: none;
  height: 32px;
  border-radius: 10px;
}

.ext-subbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.ext-kind-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
}

.ext-kind-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  min-width: 56px;
  padding: 0 12px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  cursor: pointer;
}

.ext-kind-tab.is-active {
  background: var(--color-hover);
  color: var(--color-text);
  font-weight: var(--weight-medium);
}

.ext-kind-tab__count {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
}

.ext-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: 64px 0;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}

.ext-state--error {
  flex-direction: column;
  color: var(--color-danger);
}
</style>
