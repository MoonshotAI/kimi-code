<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton } from '@moonshot-ai/app-ui';
import { ICONS, type IconName } from '@moonshot-ai/app-ui/icons';
import { usePlugins } from '@moonshot-ai/app-client/composables';
import {
  buildPluginIframeAllow,
  buildPluginIframeSandbox,
  registerRemoteViewWindow,
  useUiPlugins,
  type UiPluginPageEntry,
} from '@moonshot-ai/app-client/plugins';

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const { state: shelfState } = usePlugins();
const { pages, activePluginPageKey } = useUiPlugins();

const hostSlotEl = ref<HTMLElement | null>(null);
const activePage = computed<UiPluginPageEntry | null>(
  () => pages.value.find((entry) => entry.key === activePluginPageKey.value) ?? null,
);
const urlPages = computed(() => pages.value.filter((entry) => entry.resolvedUrl !== undefined));

function resolveIcon(raw: string | undefined): IconName {
  if (raw && raw in ICONS) return raw as IconName;
  return 'plugin';
}

function effectivePermissionsOf(pluginId: string) {
  return shelfState.installed.find((p) => p.id === pluginId)?.uiGovernance?.effectivePermissions;
}

function remoteSandbox(pluginId: string): string {
  return buildPluginIframeSandbox(effectivePermissionsOf(pluginId), 'remoteUrl');
}

function remoteAllow(pluginId: string): string | undefined {
  const allow = buildPluginIframeAllow(effectivePermissionsOf(pluginId));
  return allow || undefined;
}

const remoteWindows = new Map<string, Window>();

function bindRemoteIframe(entry: UiPluginPageEntry, el: unknown): void {
  const prev = remoteWindows.get(entry.key);
  if (el instanceof HTMLIFrameElement && el.contentWindow) {
    remoteWindows.set(entry.key, el.contentWindow);
    registerRemoteViewWindow(entry.pluginId, el.contentWindow, prev);
  } else if (prev) {
    remoteWindows.delete(entry.key);
    registerRemoteViewWindow(entry.pluginId, null, prev);
  }
}

onUnmounted(() => {
  for (const [key, win] of remoteWindows) {
    const pluginId = key.split(':')[0];
    if (pluginId) registerRemoteViewWindow(pluginId, null, win);
  }
  remoteWindows.clear();
});

defineExpose({ hostSlotEl, activePage });
</script>

<template>
  <main class="plugin-page-view" role="main" :aria-label="activePage?.title ?? ''">
    <header class="ppv-head">
      <div class="ppv-title-wrap">
        <Icon :name="resolveIcon(activePage?.icon)" size="md" />
        <h2 class="ppv-title">{{ activePage?.title }}</h2>
      </div>
      <IconButton
        size="sm"
        :label="t('common.close')"
        :tooltip="t('common.close')"
        @click="emit('close')"
      >
        <Icon name="close" size="sm" />
      </IconButton>
    </header>
    <div class="ppv-body">
      <iframe
        v-for="entry in urlPages"
        v-show="activePluginPageKey === entry.key"
        :key="entry.key"
        :ref="(el) => bindRemoteIframe(entry, el)"
        class="ppv-frame"
        :src="entry.resolvedUrl"
        :sandbox="remoteSandbox(entry.pluginId)"
        :allow="remoteAllow(entry.pluginId)"
        :title="entry.title"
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
.ppv-title {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
