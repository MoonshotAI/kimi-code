<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, RefreshIconButton } from '../../ui';
import { PluginQuickActionsMenu, PluginSandboxStatusGate } from '../../features';
import { usePlugins } from '../../client/composables';
import {
  reloadPluginSandbox,
  reportPluginSandboxCrash,
  requestPluginPermissionApproval,
  useUiPlugins,
  type UiPluginPageEntry,
} from '../../client/plugins';
import { resolvePluginIcon, useFailedIconUrls } from '../../composables/usePluginIcons';

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const { state: shelfState, setEnabled, busyKey } = usePlugins();
const uiPlugins = useUiPlugins();
const {
  pages,
  activePluginPageKey,
  pluginCrashErrors,
  pendingRuntimePermissionRequest,
  dismissPluginCrashError,
} = uiPlugins;

const hostSlotEl = ref<HTMLElement | null>(null);
const pluginQuickMenuRef = ref<InstanceType<typeof PluginQuickActionsMenu> | null>(null);
const { hasValidIconUrl, markIconUrlFailed } = useFailedIconUrls();
const resolvablePages = uiPlugins.allPages ?? pages;
const activePage = computed<UiPluginPageEntry | null>(
  () => resolvablePages.value.find((entry) => entry.key === activePluginPageKey.value) ?? null,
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
      activePage.value?.needsPermissionApproval === true,
      activePage.value?.usesHostFrame === true,
      activePage.value?.frameSrc === undefined,
    ] as const,
  ([key, needsApproval, usesHostFrame], prev) => {
    const prevKey = prev?.[0] ?? null;
    if (prevKey !== null && prevKey !== key) {
      bindPageIframe(prevKey, null);
      uiPlugins.teardownPageFrame?.(prevKey);
    }
    if (key !== null && !needsApproval && usesHostFrame) {
      uiPlugins.ensurePageFrame?.(key);
    } else if (key !== null && needsApproval) {
      bindPageIframe(key, null);
      uiPlugins.teardownPageFrame?.(key);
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

const canReloadPlugin = computed(() => Boolean(activePluginSummary.value));
const approvalPending = ref(false);
const isPermissionDialogOpenForActive = computed<boolean>(() => {
  const pid = activePage.value?.pluginId;
  if (!pid) return false;
  return approvalPending.value || pendingRuntimePermissionRequest.value?.pluginId === pid;
});

const reloadBusy = computed(() => {
  const pid = activePage.value?.pluginId;
  if (!pid) return false;
  return shelfState.busy[busyKey(pid, 'reload')] === true;
});

const crashMessage = computed<string | null>(() => {
  const pid = activePage.value?.pluginId;
  if (!pid || activePage.value?.needsPermissionApproval) return null;
  return pluginCrashErrors[pid] ?? null;
});

async function onApprovePermissions(): Promise<void> {
  const pid = activePage.value?.pluginId;
  if (!pid || approvalPending.value) return;
  approvalPending.value = true;
  try {
    await requestPluginPermissionApproval(pid);
  } finally {
    approvalPending.value = false;
  }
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

function onTitleContextMenu(event: MouseEvent): void {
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
    <header class="ppv-head">
      <div class="ppv-title-wrap" @contextmenu.prevent.stop="onTitleContextMenu">
        <img
          v-if="activePage && hasValidIconUrl(activePage.key, activePage.iconUrl)"
          class="ppv-custom-icon"
          :src="activePage.iconUrl"
          alt=""
          data-testid="plugin-page-custom-icon"
          @error="markIconUrlFailed(activePage.key, activePage.iconUrl)"
        >
        <Icon v-else :name="resolvePluginIcon(activePage?.icon, activePage?.iconName)" size="md" />
        <h2 class="ppv-title">{{ activePage?.title }}</h2>
      </div>
      <div class="ppv-actions">
        <RefreshIconButton
          v-if="canReloadPlugin && !activePage?.needsPermissionApproval"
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
    <PluginQuickActionsMenu ref="pluginQuickMenuRef" :plugin-id="activePage?.pluginId" />
    <PluginSandboxStatusGate
      v-if="crashMessage"
      mode="crash"
      :crash-message="crashMessage"
      :reload-busy="reloadBusy"
      show-disable
      test-id-prefix="plugin-page"
      dismiss-test-id="plugin-crash-dismiss-btn"
      @reload="onReload"
      @disable="onDisable"
      @dismiss-crash="onDismissCrash"
    />
    <div class="ppv-body">
      <PluginSandboxStatusGate
        v-if="activePage?.needsPermissionApproval"
        mode="permission"
        :plugin-name="activePluginSummary?.displayName || activePage.title"
        :approval-pending="approvalPending"
        :dialog-open="isPermissionDialogOpenForActive"
        test-id-prefix="plugin-page"
        @approve="onApprovePermissions"
      />
      <iframe
        v-else-if="activePage && activePage.resolvedUrl !== undefined"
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
          activePage?.needsPermissionApproval !== true &&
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
.ppv-custom-icon {
  width: 16px;
  height: 16px;
  object-fit: contain;
  border-radius: 3px;
  flex: none;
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
