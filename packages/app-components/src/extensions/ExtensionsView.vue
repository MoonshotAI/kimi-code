<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Input, Spinner, Tooltip } from '@moonshot-ai/app-ui';
import { isMacosDesktop } from '@moonshot-ai/app-core/lib';
import { usePlugins } from '@moonshot-ai/app-client/composables';
import { connectEventsIfNeeded, toast } from '@moonshot-ai/app-client/client';
import { track } from '@moonshot-ai/app-client/contracts';
import { hostsStore } from '@moonshot-ai/app-client/stores';
import AddPluginDialog from './plugins/AddPluginDialog.vue';
import InstalledPlugins from './plugins/InstalledPlugins.vue';
import PluginDetails from './plugins/PluginDetails.vue';
import PluginMarketplace from './plugins/PluginMarketplace.vue';
import WebBridgeGuideDialog from './plugins/WebBridgeGuideDialog.vue';
import { usePluginCapabilityGuides } from './plugins/usePluginCapabilityGuides';
import { usePluginDetails, type PluginSourceView } from './plugins/usePluginDetails';
import { usePluginRowStates } from './plugins/usePluginRowStates';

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
const marketplaceSearch = ref('');
const pluginsSearch = ref('');
const addPluginOpen = ref(false);
const refreshing = ref(false);
const pageRef = ref<HTMLElement | null>(null);

const { selectedRow, openDetails, closeDetails, clearDetails } = usePluginDetails({
  activeView: topTab,
  containerRef: pageRef,
  locale,
  onBeforeOpen: () => {
    addPluginOpen.value = false;
  },
});

const activeSearch = computed({
  get: () => (topTab.value === 'marketplace' ? marketplaceSearch.value : pluginsSearch.value),
  set: (value: string) => {
    if (topTab.value === 'marketplace') marketplaceSearch.value = value;
    else pluginsSearch.value = value;
  },
});

const installedCount = computed(() => installedRows.value.length);

let loadedOnce = false;

watch(
  () => props.active,
  (isActive) => {
    if (!isActive) return;
    if (!loadedOnce) {
      loadedOnce = true;
      clearRowErrors();
      connectEventsIfNeeded();
      void refresh(true).then(() => {
        if (topTab.value === 'installed') void refreshAuthorizations();
      });
    } else if (topTab.value === 'installed') {
      void refreshAuthorizations();
    }
  },
  { immediate: true },
);

watch(topTab, (tab) => {
  if (tab === 'installed') void refreshAuthorizations();
});

function selectTopTab(tab: PluginSourceView): void {
  if (topTab.value === tab) return;
  topTab.value = tab;
  track('extensions_tab_switch', { tab });
}

async function onRefresh(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await refresh(true);
    await refreshAuthorizations();
    const failure = state.error ?? state.catalogError ?? (state.capabilitiesLoadFailed ? t('settings.plugins.catalogUnavailable') : null);
    if (failure !== null) {
      toast({
        mode: 'replace',
        variant: 'danger',
        title: t('extensions.refreshFailed'),
        message: failure,
        duration: 5_000,
      });
    }
  } finally {
    refreshing.value = false;
  }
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
            <Button variant="primary" size="sm" class="ext-add-btn" @click="addPluginOpen = true">
              <Icon name="plus" size="md" />
              {{ t('extensions.addPlugin') }}
            </Button>
          </div>

          <div v-if="topTab === 'installed'" class="ext-subbar">
            <div class="ext-kind-tabs" role="tablist" :aria-label="t('extensions.installed')">
              <button
                type="button"
                role="tab"
                class="ext-kind-tab is-active"
                aria-selected="true"
              >
                {{ t('extensions.tabPlugins') }}
                <span v-if="installedCount > 0" class="ext-kind-tab__count">{{ installedCount }}</span>
              </button>
            </div>
          </div>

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
