<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Button,
  Icon,
  Input,
  SegmentedControl,
  Spinner,
} from '@moonshot-ai/app-ui';
import {
  clearPluginsInstalledListFocus,
  getRequestedPluginDetailsFocus,
  getRequestedPluginsInstalledListFocus,
  requestPluginDetailsFocus,
  usePlugins,
} from '@moonshot-ai/app-client/composables';
import { connectEventsIfNeeded } from '@moonshot-ai/app-client/client';
import { hostsStore } from '@moonshot-ai/app-client/stores';
import AddPluginDialog from '../extensions/plugins/AddPluginDialog.vue';
import InstalledPlugins from '../extensions/plugins/InstalledPlugins.vue';
import PluginDetails from '../extensions/plugins/PluginDetails.vue';
import PluginMarketplace from '../extensions/plugins/PluginMarketplace.vue';
import WebBridgeGuideDialog from '../extensions/plugins/WebBridgeGuideDialog.vue';
import { usePluginCapabilityGuides } from '../extensions/plugins/usePluginCapabilityGuides';
import { usePluginDetails, type PluginSourceView } from '../extensions/plugins/usePluginDetails';

const { t, locale } = useI18n();
const {
  state,
  rows,
  refresh,
  clearRowErrors,
} = usePlugins({ locale });

const {
  webBridgeGuideOpen,
  webBridgeChecking,
  cuPermissionWaiting,
  onPluginInstalled,
  openWebBridgeGuide,
  closeWebBridgeGuideLater,
  confirmWebBridgeGuideDone,
  selectWebBridgeBrowser,
  requestCuPermissionsFromDetail,
} = usePluginCapabilityGuides(rows);

onMounted(() => {
  clearRowErrors();
  connectEventsIfNeeded();
  void refresh(true);
});

const activeView = ref<PluginSourceView>('marketplace');
const search = ref('');
const customOpen = ref(false);
const panelRef = ref<HTMLElement | null>(null);

const { selectedRow, openDetails, closeDetails, clearDetails } = usePluginDetails({
  activeView,
  containerRef: panelRef,
  locale,
  onBeforeOpen: () => {
    customOpen.value = false;
  },
});

const requestedDetailsId = getRequestedPluginDetailsFocus();
const requestedInstalledList = getRequestedPluginsInstalledListFocus();

watch(
  requestedInstalledList,
  (wantInstalledList) => {
    if (!wantInstalledList) return;
    clearPluginsInstalledListFocus();
    requestPluginDetailsFocus(null);
    clearDetails();
    activeView.value = 'installed';
  },
  { immediate: true },
);

watch(
  [requestedDetailsId, rows, () => state.loaded],
  ([targetId]) => {
    if (!targetId) return;
    const installedMatch = rows.value.find(
      (row) => row.installedPlugin?.id === targetId || (row.installedPlugin !== undefined && row.id === targetId),
    );
    if (installedMatch) {
      activeView.value = 'installed';
      requestPluginDetailsFocus(null);
      void openDetails(installedMatch);
      return;
    }
    const marketplaceMatch = rows.value.find((row) => row.id === targetId);
    if (marketplaceMatch) {
      activeView.value = 'marketplace';
      requestPluginDetailsFocus(null);
      void openDetails(marketplaceMatch);
      return;
    }
    if (state.loaded && !state.loading) {
      requestPluginDetailsFocus(null);
    }
  },
  { immediate: true },
);

const viewOptions = computed(() => [
  { value: 'marketplace', label: t('settings.plugins.marketplace') },
  { value: 'installed', label: t('settings.plugins.myPlugins') },
]);

function selectView(value: string): void {
  activeView.value = value === 'installed' ? 'installed' : 'marketplace';
}

function onCustomInstalled(): void {
  customOpen.value = false;
  activeView.value = 'installed';
  clearDetails();
}
</script>

<template>
  <section ref="panelRef" class="sec plugins-panel">
    <h3 class="pp-panel-title">{{ t('settings.tabs.plugins') }}</h3>
    <p v-if="hostsStore().hosts.length > 0" class="pp-scope-hint">{{ t('settings.plugins.localOnlyHint') }}</p>

    <template v-if="selectedRow === undefined">
      <div class="pp-toolbar">
        <SegmentedControl
          :model-value="activeView"
          :options="viewOptions"
          size="sm"
          @update:model-value="selectView"
        />
        <div class="pp-tools">
          <div
            class="pp-search"
            :class="{ 'pp-search--hidden': activeView !== 'marketplace' }"
            :aria-hidden="activeView !== 'marketplace'"
            :inert="activeView === 'marketplace' ? undefined : true"
          >
            <Icon name="search" size="sm" class="pp-search-icon" />
            <Input
              v-model="search"
              size="sm"
              :disabled="activeView !== 'marketplace'"
              :placeholder="t('settings.plugins.searchPlaceholder')"
              :aria-label="t('settings.plugins.searchPlaceholder')"
            />
          </div>
          <Button variant="outline" @click="customOpen = true">
            <Icon name="plus" size="md" />
            {{ t('settings.plugins.customInstall') }}
          </Button>
        </div>
      </div>
      <AddPluginDialog
        :open="customOpen"
        @close="customOpen = false"
        @installed="onCustomInstalled"
      />
      <div v-if="state.catalogError || state.capabilitiesLoadFailed" class="pp-notice" role="status">
        <span>{{ t('settings.plugins.catalogUnavailable') }}</span>
        <Button variant="secondary" @click="refresh(true)">
          {{ t('settings.plugins.retry') }}
        </Button>
      </div>
    </template>

    <div v-if="state.loading && !state.loaded" class="pp-loading">
      <Spinner size="sm" />
      <span>{{ t('common.loading') }}</span>
    </div>

    <div v-else-if="state.error" class="pp-load-error" role="alert">
      <span class="pp-load-error-text">{{ state.error }}</span>
      <Button variant="secondary" @click="refresh(true)">
        {{ t('settings.plugins.retry') }}
      </Button>
    </div>

    <PluginDetails
      v-else-if="selectedRow"
      :row="selectedRow"
      :source-view="activeView"
      :cu-permission-waiting="cuPermissionWaiting"
      @back="closeDetails"
      @installed="onPluginInstalled"
      @open-webbridge-guide="openWebBridgeGuide('detail')"
      @request-cu-permissions="requestCuPermissionsFromDetail"
    />

    <PluginMarketplace
      v-else-if="activeView === 'marketplace'"
      :search="search"
      @details="openDetails"
      @installed="onPluginInstalled"
    />

    <InstalledPlugins
      v-else
      @details="openDetails"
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

<style scoped src="./settings-common.css"></style>

<style scoped>
.plugins-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.pp-panel-title {
  margin: 0;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
}

.pp-scope-hint {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}

.pp-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.pp-tools {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.pp-search {
  position: relative;
  width: 200px;
}

.pp-search--hidden {
  visibility: hidden;
}

.pp-search-icon {
  position: absolute;
  top: 50%;
  left: var(--space-3);
  z-index: 1;
  color: var(--color-text-faint);
  pointer-events: none;
  transform: translateY(-50%);
}

.pp-search :deep(.ui-input) {
  padding-left: 30px;
}

.pp-notice,
.pp-load-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-xl);
  background: var(--color-surface-raised);
  font-size: var(--text-xs);
}

.pp-notice {
  color: var(--color-text-muted);
}

.pp-load-error-text {
  color: var(--color-danger);
  font-size: var(--text-sm);
}

.pp-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: var(--space-6) 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
}
</style>
