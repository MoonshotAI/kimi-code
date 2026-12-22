<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton } from '@moonshot-ai/app-ui';
import { ICONS, type IconName } from '@moonshot-ai/app-ui/icons';
import { PluginQuickActionsMenu } from '@moonshot-ai/app-components';
import { usePlugins } from '@moonshot-ai/app-client/composables';
import {
  reloadPluginSandbox,
  requestPluginPermissionApproval,
  useUiPlugins,
  type UiPluginPageEntry,
} from '@moonshot-ai/app-client/plugins';

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const { state: shelfState, setEnabled, busyKey } = usePlugins();
const {
  pages,
  activePluginPageKey,
  pluginCrashErrors,
  pendingRuntimePermissionRequest,
  dismissPluginCrashError,
} = useUiPlugins();

const hostSlotEl = ref<HTMLElement | null>(null);
const pluginQuickMenuRef = ref<InstanceType<typeof PluginQuickActionsMenu> | null>(null);
const failedPluginPageIcons = ref<Record<string, string>>({});
const activePage = computed<UiPluginPageEntry | null>(
  () => pages.value.find((entry) => entry.key === activePluginPageKey.value) ?? null,
);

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

function resolveIcon(raw: string | undefined, iconName?: IconName): IconName {
  if (iconName && iconName in ICONS && Object.hasOwn(ICONS, iconName)) return iconName;
  if (raw && raw in ICONS && Object.hasOwn(ICONS, raw)) return raw as IconName;
  return 'plugin';
}

function hasValidPluginPageIconUrl(
  page: UiPluginPageEntry | null,
): page is UiPluginPageEntry & { iconUrl: string } {
  return Boolean(page?.iconUrl && failedPluginPageIcons.value[page.key] !== page.iconUrl);
}

function onPluginPageIconError(page: UiPluginPageEntry | null): void {
  if (!page?.iconUrl) return;
  failedPluginPageIcons.value = {
    ...failedPluginPageIcons.value,
    [page.key]: page.iconUrl,
  };
}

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
          v-if="hasValidPluginPageIconUrl(activePage)"
          class="ppv-custom-icon"
          :src="activePage.iconUrl"
          alt=""
          data-testid="plugin-page-custom-icon"
          @error="onPluginPageIconError(activePage)"
        >
        <Icon v-else :name="resolveIcon(activePage?.icon, activePage?.iconName)" size="md" />
        <h2 class="ppv-title">{{ activePage?.title }}</h2>
      </div>
      <div class="ppv-actions">
        <IconButton
          v-if="canReloadPlugin && !activePage?.needsPermissionApproval"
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
        <IconButton
          size="sm"
          :label="t('common.close')"
          :tooltip="t('common.close')"
          data-testid="plugin-crash-dismiss-btn"
          @click="onDismissCrash"
        >
          <Icon name="close" size="sm" />
        </IconButton>
      </div>
    </div>
    <div class="ppv-body">
      <div
        v-if="activePage?.needsPermissionApproval"
        class="ppv-perm-gate"
        :class="{ 'is-dialog-open': isPermissionDialogOpenForActive }"
        data-testid="plugin-page-permission-gate"
      >
        <div class="ppv-perm-card">
          <Icon name="shield-question" size="lg" class="ppv-perm-icon" />
          <h3 class="ppv-perm-title">{{ t('settings.plugins.permissionGateTitle') }}</h3>
          <p class="ppv-perm-desc">
            {{
              t('settings.plugins.permissionGateDesc', {
                name: activePluginSummary?.displayName || activePage.title,
              })
            }}
          </p>
          <Button
            size="sm"
            variant="primary"
            :loading="approvalPending"
            data-testid="plugin-page-permission-gate-btn"
            @click="onApprovePermissions"
          >
            {{ t('settings.plugins.permissionGateAction') }}
          </Button>
        </div>
      </div>
      <iframe
        v-else-if="activePage && activePage.resolvedUrl !== undefined"
        :key="`${activePage.key}:${activePage.bootNonce}`"
        class="ppv-frame"
        :src="activePage.resolvedUrl"
        :sandbox="activePage.iframeSandbox"
        :allow="activePage.iframeAllow || undefined"
        :title="activePage.title"
      />
      <div
        v-show="activePage?.needsPermissionApproval !== true && activePage?.usesHostFrame === true"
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
.ppv-perm-gate {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-6);
  box-sizing: border-box;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.ppv-perm-gate.is-dialog-open {
  opacity: 0;
  pointer-events: none;
}
.ppv-perm-card {
  max-width: 340px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: var(--space-2-5);
}
.ppv-perm-icon {
  color: var(--color-text-muted);
}
.ppv-perm-title {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.ppv-perm-desc {
  margin: 0;
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--color-text-muted);
}
</style>
