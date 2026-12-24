<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Menu, MenuItem } from '../../ui';
import type { IconName } from '../../ui/icons/icons';
import type { SessionInfoCardMenu } from '../../core/lib/sessionInfoLayout';
import {
  openAllPluginsManager,
  openPluginSettings,
  usePlugins,
  type PluginRowAction,
} from '../../client/composables';
import {
  doesPluginNeedPermissionApproval,
  openPluginDebugWindow,
  reloadPluginSandbox,
  requestPluginPermissionApproval,
  useUiPlugins,
} from '../../client/plugins';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import ConfirmDialog from '../dialogs/ConfirmDialog.vue';

const props = defineProps<{
  pluginId?: string;
  sessionInfoCardMenu?: SessionInfoCardMenu;
}>();

const emit = defineEmits<{
  openSettings: [pluginId: string];
  manageAll: [];
  disabled: [pluginId: string];
  removed: [pluginId: string];
}>();

const { t, locale } = useI18n();
const { state, rows, remove, setEnabled, busyKey } = usePlugins({ locale });
const { activePluginPageKey, closePluginPage, pages, canMovePageOrder, movePageOrder } = useUiPlugins();

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const anchored = useAnchoredMenu(menuRef);
const targetPluginId = ref<string | null>(props.pluginId ?? null);
const activeAnchorKey = ref<string | null>(null);
let returnFocus: HTMLElement | undefined;

watch(
  () => props.pluginId,
  (nextId) => {
    if (!anchored.open.value && nextId !== undefined) {
      targetPluginId.value = nextId;
    }
  },
);

watch(anchored.open, (isOpen) => {
  if (!isOpen) {
    activeAnchorKey.value = null;
  }
});

const resolvedPluginId = computed(() => (targetPluginId.value ?? props.pluginId ?? '').trim());

const matchedRow = computed(() => {
  const pid = resolvedPluginId.value;
  if (!pid) return undefined;
  return rows.value.find((row) => row.installedPlugin?.id === pid || row.id === pid);
});

const installedPlugin = computed(() => {
  const pid = resolvedPluginId.value;
  if (!pid) return undefined;
  return matchedRow.value?.installedPlugin ?? state.installed.find((item) => item.id === pid);
});

const pluginDisplayName = computed(() => {
  const pid = resolvedPluginId.value;
  return matchedRow.value?.displayName || installedPlugin.value?.displayName || pid;
});

const isManaged = computed(() => installedPlugin.value?.managed === true);
const isCapabilityRequired = computed(() => matchedRow.value?.capabilityRequired === true);

function isActionBusy(id: string, action: PluginRowAction): boolean {
  if (!id) return false;
  return state.busy[busyKey(id, action)] === true;
}

const pluginBusy = computed(() => {
  const pid = resolvedPluginId.value;
  if (!pid) return false;
  return (
    isActionBusy(pid, 'install') ||
    isActionBusy(pid, 'reload') ||
    isActionBusy(pid, 'remove') ||
    isActionBusy(pid, 'toggle') ||
    isActionBusy(pid, 'governance')
  );
});

const hasPendingPermissions = computed(
  () =>
    !isManaged.value &&
    installedPlugin.value !== undefined &&
    doesPluginNeedPermissionApproval(installedPlugin.value),
);

const showReloadItem = computed(() => !isManaged.value && !isCapabilityRequired.value);

const showDebugWindowItem = computed(
  () =>
    state.uiPluginsEnabled &&
    !isManaged.value &&
    !isCapabilityRequired.value &&
    installedPlugin.value !== undefined,
);

const showDisableItem = computed(
  () => installedPlugin.value === undefined || installedPlugin.value.enabled,
);

const pageOrderKey = computed(() => {
  const key = activeAnchorKey.value;
  if (key === null || pages.value.length < 2) return null;
  return pages.value.some((page) => page.key === key) ? key : null;
});

function onMovePage(direction: 'up' | 'down'): void {
  const key = pageOrderKey.value;
  if (key === null) return;
  movePageOrder(key, direction);
  closeMenu({ refocus: true });
}

const showRemoveItem = computed(
  () => !isManaged.value && installedPlugin.value !== undefined,
);

function closeMenu(options?: { refocus?: boolean }): void {
  anchored.close();
  activeAnchorKey.value = null;
  if (options?.refocus && returnFocus?.isConnected) {
    returnFocus.focus();
  }
}

async function toggleAnchored(
  event: MouseEvent,
  options?: { pluginId?: string; anchorKey?: string; align?: 'left' | 'right' },
): Promise<void> {
  const pid = (options?.pluginId ?? props.pluginId ?? '').trim();
  if (!pid) return;
  const nextKey = options?.anchorKey ?? pid;
  if (anchored.open.value && activeAnchorKey.value === nextKey) {
    closeMenu({ refocus: true });
    return;
  }
  if (anchored.open.value) {
    anchored.close();
  }
  targetPluginId.value = pid;
  activeAnchorKey.value = nextKey;
  returnFocus = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
  await anchored.showAnchored(event, options?.align ?? 'right');
  if (anchored.open.value) {
    anchored.focusFirstItem();
  }
}

async function openContextMenu(
  event: MouseEvent,
  options?: { pluginId?: string; anchorKey?: string },
): Promise<void> {
  const pid = (options?.pluginId ?? props.pluginId ?? '').trim();
  if (!pid) return;
  const nextKey = options?.anchorKey ?? pid;
  if (anchored.open.value) {
    anchored.close();
  }
  targetPluginId.value = pid;
  activeAnchorKey.value = nextKey;
  returnFocus = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
  await anchored.openAt(event.clientX, event.clientY);
  if (anchored.open.value) {
    anchored.focusFirstItem();
  }
}

function isOpenForKey(key: string): boolean {
  return anchored.open.value && activeAnchorKey.value === key;
}

function onMenuKeydown(event: KeyboardEvent): void {
  anchored.onMenuKeydown(event, () => closeMenu({ refocus: true }));
}

const cardLayoutItems = computed(() => {
  const key = activeAnchorKey.value;
  if (!props.sessionInfoCardMenu || key === null) return [];
  return props.sessionInfoCardMenu.itemsFor(key);
});

function onSelectCardLayout(actionId: string): void {
  const key = activeAnchorKey.value;
  if (key === null || !props.sessionInfoCardMenu) return;
  props.sessionInfoCardMenu.select(key, actionId);
  closeMenu({ refocus: true });
}

async function onApprovePermissions(): Promise<void> {
  const pid = resolvedPluginId.value;
  if (!pid || pluginBusy.value) return;
  closeMenu();
  await requestPluginPermissionApproval(pid);
}

function onOpenSettings(): void {
  const pid = resolvedPluginId.value;
  if (!pid) return;
  closeMenu();
  openPluginSettings(pid);
  emit('openSettings', pid);
}

async function onReloadPlugin(): Promise<void> {
  const pid = resolvedPluginId.value;
  if (!pid || pluginBusy.value) return;
  closeMenu();
  await reloadPluginSandbox(pid);
}

async function onOpenDebugWindow(): Promise<void> {
  const pid = resolvedPluginId.value;
  const name = pluginDisplayName.value;
  if (!pid || pluginBusy.value) return;
  closeMenu();
  await openPluginDebugWindow({
    pluginId: pid,
    pluginName: name,
  });
}

async function onDisablePlugin(): Promise<void> {
  const pid = resolvedPluginId.value;
  if (!pid || pluginBusy.value || isManaged.value) return;
  closeMenu();
  const wasViewingPage = activePluginPageKey.value?.startsWith(`${pid}:`) === true;
  await setEnabled(pid, false);
  if (wasViewingPage || activePluginPageKey.value?.startsWith(`${pid}:`)) {
    closePluginPage({ urlMode: 'replace' });
  }
  emit('disabled', pid);
}

const removeConfirmOpen = ref(false);
const deleteDataOnRemove = ref(false);
const removeTargetId = ref('');
const removeTargetName = ref('');

const removeBusyForTarget = computed(() =>
  removeTargetId.value ? isActionBusy(removeTargetId.value, 'remove') : false,
);

function requestUninstall(explicitPluginId?: string): void {
  const pid = (explicitPluginId ?? resolvedPluginId.value).trim();
  if (!pid) return;
  const row = rows.value.find((r) => r.installedPlugin?.id === pid || r.id === pid);
  const inst = row?.installedPlugin ?? state.installed.find((p) => p.id === pid);
  if (!inst || inst.managed) return;
  removeTargetId.value = pid;
  removeTargetName.value = row?.displayName || inst.displayName || pid;
  deleteDataOnRemove.value = false;
  closeMenu();
  removeConfirmOpen.value = true;
}

function cancelRemovePlugin(): void {
  removeConfirmOpen.value = false;
  void nextTick(() => {
    if (returnFocus?.isConnected) returnFocus.focus();
  });
}

async function confirmRemovePlugin(): Promise<void> {
  const pid = removeTargetId.value;
  if (!pid || removeBusyForTarget.value) return;
  const wasViewingPage = activePluginPageKey.value?.startsWith(`${pid}:`) === true;
  try {
    if (deleteDataOnRemove.value) {
      await remove(pid, { deleteData: true });
    } else {
      await remove(pid);
    }
    if (wasViewingPage || activePluginPageKey.value?.startsWith(`${pid}:`)) {
      closePluginPage({ urlMode: 'replace' });
    }
    emit('removed', pid);
  } finally {
    removeConfirmOpen.value = false;
    void nextTick(() => {
      if (returnFocus?.isConnected) returnFocus.focus();
    });
  }
}

function onManageAllPlugins(): void {
  closeMenu();
  openAllPluginsManager();
  emit('manageAll');
}

defineExpose({
  open: anchored.open,
  activeAnchorKey,
  isOpenForKey,
  toggleAnchored,
  openContextMenu,
  requestUninstall,
  close: closeMenu,
});
</script>

<template>
  <Teleport to="body">
    <Transition name="ui-menu-pop">
      <Menu
        v-if="anchored.open.value"
        ref="menuRef"
        class="ui-menu-floating plugin-quick-menu"
        :style="anchored.menuStyle.value"
        data-testid="plugin-quick-menu"
        @click.stop
        @contextmenu.prevent.stop
        @keydown="onMenuKeydown"
      >
        <MenuItem
          v-if="hasPendingPermissions"
          :disabled="pluginBusy"
          data-testid="plugin-quick-action-approve"
          @click="onApprovePermissions"
        >
          <Icon name="shield-question" size="sm" />
          <span>{{ t('settings.plugins.confirmPermissionsAction') }}</span>
        </MenuItem>
        <MenuItem
          data-testid="plugin-quick-action-settings"
          @click="onOpenSettings"
        >
          <Icon name="settings" size="sm" />
          <span>{{ t('settings.plugins.pluginSettingsAndPermissions') }}</span>
        </MenuItem>
        <MenuItem
          v-if="showReloadItem"
          :disabled="pluginBusy"
          data-testid="plugin-quick-action-reload"
          @click="onReloadPlugin"
        >
          <Icon name="refresh" size="sm" />
          <span>{{ t('settings.plugins.reloadPluginAction') }}</span>
        </MenuItem>
        <MenuItem
          v-if="showDebugWindowItem"
          :disabled="pluginBusy"
          data-testid="plugin-quick-action-debug"
          @click="onOpenDebugWindow"
        >
          <Icon name="terminal" size="sm" />
          <span>{{ t('settings.plugins.openDebugWindow') }}</span>
        </MenuItem>
        <template v-if="pageOrderKey !== null">
          <MenuItem separator />
          <MenuItem
            :disabled="!canMovePageOrder(pageOrderKey, 'up')"
            data-testid="plugin-quick-action-move-up"
            @click="onMovePage('up')"
          >
            <Icon name="arrow-up" size="sm" />
            <span>{{ t('settings.plugins.movePluginPageUp') }}</span>
          </MenuItem>
          <MenuItem
            :disabled="!canMovePageOrder(pageOrderKey, 'down')"
            data-testid="plugin-quick-action-move-down"
            @click="onMovePage('down')"
          >
            <Icon name="arrow-down" size="sm" />
            <span>{{ t('settings.plugins.movePluginPageDown') }}</span>
          </MenuItem>
        </template>
        <MenuItem v-if="showDisableItem || showRemoveItem" separator />
        <MenuItem
          v-if="showDisableItem"
          :disabled="pluginBusy || isManaged"
          data-testid="plugin-quick-action-disable"
          @click="onDisablePlugin"
        >
          <Icon name="power" size="sm" />
          <span>{{ t('settings.plugins.disablePluginAction') }}</span>
        </MenuItem>
        <MenuItem
          v-if="showRemoveItem"
          danger
          :disabled="pluginBusy"
          data-testid="plugin-quick-action-remove"
          @click="requestUninstall()"
        >
          <Icon name="trash" size="sm" />
          <span>{{ t('settings.plugins.uninstallPluginAction') }}</span>
        </MenuItem>
        <MenuItem separator />
        <MenuItem
          data-testid="plugin-quick-action-manage-all"
          @click="onManageAllPlugins"
        >
          <Icon name="plugin" size="sm" />
          <span>{{ t('settings.plugins.manageAllPlugins') }}</span>
        </MenuItem>
        <template v-if="cardLayoutItems.length > 0">
          <MenuItem separator />
          <template
            v-for="(item, index) in cardLayoutItems"
            :key="item.kind === 'separator' ? `sep-${index}` : item.id"
          >
            <MenuItem v-if="item.kind === 'separator'" separator />
            <MenuItem
              v-else
              :disabled="item.disabled"
              :data-testid="`plugin-quick-card-${item.id.replace(/[^a-zA-Z0-9_-]+/g, '-')}`"
              @click="onSelectCardLayout(item.id)"
            >
              <Icon v-if="item.icon" :name="item.icon as IconName" size="sm" />
              <span>{{ item.label }}</span>
            </MenuItem>
          </template>
        </template>
      </Menu>
    </Transition>
  </Teleport>
  <ConfirmDialog
    :open="removeConfirmOpen"
    :title="t('settings.plugins.removeConfirmTitle')"
    :message="t('settings.plugins.removeConfirmMessage', { name: removeTargetName })"
    :confirm-label="t('settings.plugins.remove')"
    :checkbox-label="t('settings.plugins.removeDeleteDataCheck')"
    :checked="deleteDataOnRemove"
    :loading="removeBusyForTarget"
    variant="danger"
    initial-focus="cancel"
    @update:open="removeConfirmOpen = $event"
    @update:checked="deleteDataOnRemove = $event"
    @confirm="confirmRemovePlugin"
    @cancel="cancelRemovePlugin"
  />
</template>

<style scoped>
.plugin-quick-menu {
  min-width: 196px;
  user-select: none;
}
</style>
