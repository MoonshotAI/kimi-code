<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, RefreshIconButton } from '../../ui';
import { PluginQuickActionsMenu, PluginSandboxStatusGate } from '../../features';
import { usePlugins } from '../../client/composables';
import {
  isPluginDevEligible,
  reloadPluginSandbox,
  reportPluginSandboxCrash,
  useUiPlugins,
  type UiPluginPageEntry,
} from '../../client/plugins';

defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const { state: shelfState, busyKey } = usePlugins();
const uiPlugins = useUiPlugins();
const {
  pages,
  activePluginPageKey,
  pluginCrashErrors,
  dismissPluginCrashError,
} = uiPlugins;

const hostSlotEl = ref<HTMLElement | null>(null);
const pluginQuickMenuRef = ref<InstanceType<typeof PluginQuickActionsMenu> | null>(null);
const activePage = computed<UiPluginPageEntry | null>(
  () => pages.value.find((entry) => entry.key === activePluginPageKey.value) ?? null,
);

function bindPageIframe(pageKey: string, el: unknown): void {
  const nextWin = el instanceof HTMLIFrameElement ? el.contentWindow : null;
  uiPlugins.registerPageIframeWindow?.(pageKey, nextWin);
}

function onPageFrameLoad(page: UiPluginPageEntry, event: Event): void {
  const iframe = event.currentTarget instanceof HTMLIFrameElement ? event.currentTarget : null;
  bindPageIframe(page.key, iframe);
}

watch(
  () =>
    [
      activePage.value?.key ?? null,
      activePage.value?.usesHostFrame === true,
      activePage.value?.frameSrc === undefined,
    ] as const,
  ([key, usesHostFrame], prev) => {
    const prevKey = prev?.[0] ?? null;
    if (prevKey !== null && prevKey !== key) {
      bindPageIframe(prevKey, null);
      uiPlugins.teardownPageFrame?.(prevKey);
    }
    if (key !== null && usesHostFrame) {
      uiPlugins.ensurePageFrame?.(key);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  const currentKey = activePage.value?.key;
  if (currentKey) {
    bindPageIframe(currentKey, null);
    uiPlugins.teardownPageFrame?.(currentKey);
  }
});

const activePluginSummary = computed(() => {
  const pid = activePage.value?.pluginId;
  if (!pid) return undefined;
  return shelfState.installed.find((p) => p.id === pid);
});

const canReloadPlugin = computed(() =>
  isPluginDevEligible(activePluginSummary.value, {
    pluginDevMode: uiPlugins.pluginDevMode?.value === true,
  }),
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

async function onReload(): Promise<void> {
  const pid = activePage.value?.pluginId;
  if (!pid || reloadBusy.value) return;
  await reloadPluginSandbox(pid);
}

function onDismissCrash(): void {
  const pid = activePage.value?.pluginId;
  if (!pid) return;
  if (typeof dismissPluginCrashError === 'function') {
    dismissPluginCrashError(pid);
  } else {
    delete pluginCrashErrors[pid];
  }
}

function onToggleMoreMenu(event: MouseEvent): void {
  const page = activePage.value;
  if (!page) return;
  void pluginQuickMenuRef.value?.toggleAnchored(event, {
    pluginId: page.pluginId,
    anchorKey: page.key,
    align: 'right',
  });
}

function onHeaderContextMenu(event: MouseEvent): void {
  const page = activePage.value;
  if (!page) return;
  void pluginQuickMenuRef.value?.openContextMenu(event, {
    pluginId: page.pluginId,
    anchorKey: page.key,
  });
}

defineExpose({ hostSlotEl, activePage });
</script>

<template>
  <main class="plugin-page-view" role="main" :aria-label="activePage?.title ?? ''">
    <header class="ppv-head" @contextmenu.prevent.stop="onHeaderContextMenu">
      <div class="ppv-actions">
        <RefreshIconButton
          v-if="canReloadPlugin"
          size="sm"
          :label="t('settings.plugins.reloadPlugin')"
          :tooltip="t('settings.plugins.reloadPlugin')"
          :loading="reloadBusy"
          data-testid="plugin-page-reload-btn"
          @click="onReload"
        />
        <IconButton
          v-if="activePage"
          size="sm"
          :label="t('settings.plugins.moreActions')"
          :tooltip="t('settings.plugins.moreActions')"
          aria-haspopup="menu"
          :aria-expanded="pluginQuickMenuRef?.open === true"
          data-testid="plugin-page-more-btn"
          @click.stop="onToggleMoreMenu"
        >
          <Icon name="dots-horizontal" size="sm" />
        </IconButton>
      </div>
    </header>
    <PluginQuickActionsMenu ref="pluginQuickMenuRef" :plugin-id="activePage?.pluginId" />
    <PluginSandboxStatusGate
      v-if="crashMessage"
      :crash-message="crashMessage"
      :reload-busy="reloadBusy"
      test-id-prefix="plugin-page"
      dismiss-test-id="plugin-crash-dismiss-btn"
      @reload="onReload"
      @dismiss-crash="onDismissCrash"
    />
    <div class="ppv-body">
      <iframe
        v-if="activePage && activePage.resolvedUrl !== undefined"
        :key="`${activePage.key}:${activePage.bootNonce}`"
        class="ppv-frame"
        :src="activePage.resolvedUrl"
        :sandbox="activePage.iframeSandbox"
        :allow="activePage.iframeAllow || undefined"
        :title="activePage.title"
      />
      <iframe
        v-else-if="activePage && activePage.frameSrc !== undefined"
        :key="activePage.frameBootKey ?? `${activePage.key}:${activePage.bootNonce}`"
        :ref="(el) => bindPageIframe(activePage!.key, el)"
        class="ppv-frame"
        :src="activePage.frameSrc"
        :sandbox="activePage.iframeSandbox"
        :allow="activePage.iframeAllow || undefined"
        :title="activePage.title"
        :data-plugin-page-frame="activePage.key"
        @load="onPageFrameLoad(activePage, $event)"
        @error="reportPluginSandboxCrash(activePage.pluginId, 'Failed to load extension page sandbox frame')"
      />
      <div
        v-show="
          activePage?.usesHostFrame === true &&
          activePage?.frameSrc === undefined
        "
        ref="hostSlotEl"
        class="ppv-host-slot"
      />
    </div>
  </main>
</template>

<style scoped>
.plugin-page-view {
  grid-column: 3;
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
  justify-content: flex-end;
  gap: var(--space-3);
  padding: 0 var(--space-4);
  -webkit-app-region: drag;
}
.ppv-head :deep(button) {
  -webkit-app-region: no-drag;
}
.ppv-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  flex: none;
}
.ppv-body {
  position: relative;
  display: flex;
  flex-direction: column;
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
