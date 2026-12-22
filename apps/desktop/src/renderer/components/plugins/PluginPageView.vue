<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton } from '@moonshot-ai/app-ui';
import { ICONS, type IconName } from '@moonshot-ai/app-ui/icons';
import { usePlugins } from '@moonshot-ai/app-client/composables';
import {
  reloadPluginSandbox,
  useUiPlugins,
  type UiPluginPageEntry,
} from '@moonshot-ai/app-client/plugins';

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const { state: shelfState, setEnabled, busyKey } = usePlugins();
const { pages, activePluginPageKey, pluginCrashErrors } = useUiPlugins();

const hostSlotEl = ref<HTMLElement | null>(null);
const activePage = computed<UiPluginPageEntry | null>(
  () => pages.value.find((entry) => entry.key === activePluginPageKey.value) ?? null,
);

const activePluginSummary = computed(() => {
  const pid = activePage.value?.pluginId;
  if (!pid) return undefined;
  return shelfState.installed.find((p) => p.id === pid);
});

const isLocalPathPlugin = computed(
  () =>
    activePluginSummary.value?.source === 'local-path' &&
    Boolean(activePluginSummary.value.originalSource),
);

const reloadBusy = computed(() => {
  const pid = activePage.value?.pluginId;
  if (!pid) return false;
  return shelfState.busy[busyKey(pid, 'reload')] === true;
});

const crashMessage = computed<string | null>(() => {
  const pid = activePage.value?.pluginId;
  if (!pid) return null;
  return pluginCrashErrors[pid] ?? null;
});

function resolveIcon(raw: string | undefined): IconName {
  if (raw && raw in ICONS) return raw as IconName;
  return 'plugin';
}

async function onReload(): Promise<void> {
  const pid = activePage.value?.pluginId;
  if (!pid || reloadBusy.value) return;
  await reloadPluginSandbox(pid);
}

async function onDisable(): Promise<void> {
  const pid = activePage.value?.pluginId;
  if (!pid) return;
  await setEnabled(pid, false);
  emit('close');
}

defineExpose({ hostSlotEl, activePage });
</script>

<template>
  <main class="plugin-page-view" role="main" :aria-label="activePage?.title ?? ''">
    <header class="ppv-head">
      <div class="ppv-title-wrap">
        <Icon :name="resolveIcon(activePage?.icon)" size="md" />
        <h2 class="ppv-title">{{ activePage?.title }}</h2>
      </div>
      <div class="ppv-actions">
        <IconButton
          v-if="isLocalPathPlugin"
          size="sm"
          :label="t('settings.plugins.reloadPlugin')"
          :tooltip="t('settings.plugins.reloadPlugin')"
          :disabled="reloadBusy"
          data-testid="plugin-page-reload-btn"
          @click="onReload"
        >
          <Icon name="refresh" size="sm" />
        </IconButton>
        <IconButton
          size="sm"
          :label="t('common.close')"
          :tooltip="t('common.close')"
          @click="emit('close')"
        >
          <Icon name="close" size="sm" />
        </IconButton>
      </div>
    </header>
    <div v-if="crashMessage" class="ppv-crash-bar" role="alert" data-testid="plugin-page-crash-bar">
      <Icon name="alert-triangle" size="sm" class="ppv-crash-icon" />
      <span class="ppv-crash-text">
        {{ t('settings.plugins.sandboxCrashBanner', { message: crashMessage }) }}
      </span>
      <div class="ppv-crash-actions">
        <Button size="xs" variant="secondary" :loading="reloadBusy" @click="onReload">
          {{ t('settings.plugins.reloadPlugin') }}
        </Button>
        <Button size="xs" variant="secondary" @click="onDisable">
          {{ t('settings.plugins.disablePlugin') }}
        </Button>
      </div>
    </div>
    <div class="ppv-body">
      <iframe
        v-if="activePage && activePage.resolvedUrl !== undefined"
        :key="activePage.key"
        class="ppv-frame"
        :src="activePage.resolvedUrl"
        :sandbox="activePage.iframeSandbox"
        :allow="activePage.iframeAllow || undefined"
        :title="activePage.title"
      />
      <div
        v-show="activePage?.usesHostFrame === true"
        ref="hostSlotEl"
        class="ppv-host-slot"
      />
    </div>
  </main>
</template>

<style scoped>
.plugin-page-view {
  grid-column: 3 / -1;
  grid-row: 1 / -1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--color-bg);
  color: var(--color-text);
}
.ppv-head {
  height: var(--panel-head-h, 48px);
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 0 var(--space-4);
  border-bottom: var(--p-hairline) solid var(--color-line);
  -webkit-app-region: drag;
}
.ppv-head :deep(button) {
  -webkit-app-region: no-drag;
}
.ppv-title-wrap {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.ppv-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  flex: none;
}
.ppv-title {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ppv-crash-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4);
  border-bottom: var(--p-hairline) solid var(--color-danger-bd, var(--color-warning-bd));
  background: var(--color-danger-soft, var(--color-warning-soft));
  font-size: var(--text-xs);
}
.ppv-crash-icon {
  flex: none;
  color: var(--color-danger);
}
.ppv-crash-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ppv-crash-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  flex: none;
}
.ppv-body {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.ppv-frame,
.ppv-host-slot {
  width: 100%;
  height: 100%;
  border: none;
  display: block;
  box-sizing: border-box;
}
</style>
