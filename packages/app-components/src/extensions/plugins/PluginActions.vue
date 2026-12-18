<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Button,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  Switch,
  menuNavigationIndex,
} from '@moonshot-ai/app-ui';
import {
  isMembershipCreditPlugin,
  pluginRowShowsInstall,
  useCodeMembership,
  usePlugins,
  useMcpAuthorization,
  type PluginRowAction,
  type PluginViewModel,
} from '@moonshot-ai/app-client/composables';
import { openUpgrade, hasDeclaredPluginUiPermissions } from '@moonshot-ai/app-core/lib';
import type { AppPluginUiPermissions } from '@moonshot-ai/app-core/api';
import { useAnchoredMenu } from '../../composables/useAnchoredMenu';
import ConfirmDialog from '../../dialogs/ConfirmDialog.vue';
import PluginIcon from './PluginIcon.vue';
import PluginPermissionDialog from './PluginPermissionDialog.vue';

const props = defineProps<{
  row: PluginViewModel;
  installVariant?: 'primary' | 'secondary';
}>();
const emit = defineEmits<{ installed: [row: PluginViewModel] }>();
const { t, locale } = useI18n();
const {
  state,
  installRow,
  reinstallPlugin,
  loadPluginCapabilities,
  approvePendingPermissions,
  remove,
  setEnabled,
  busyKey,
} = usePlugins({ locale });
const { authorizePlugin } = useMcpAuthorization();

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, toggleAnchored, close } = useAnchoredMenu(menuRef);
let returnFocus: HTMLElement | undefined;

const installBusy = computed(() =>
  isBusy(props.row.installId, 'install') ||
  (props.row.installedPlugin !== undefined && isBusy(props.row.installedPlugin.id, 'install')),
);
const governanceBusy = computed(() =>
  props.row.installedPlugin === undefined ? false : isBusy(props.row.installedPlugin.id, 'governance'),
);
const removeBusy = computed(() =>
  props.row.installedPlugin === undefined ? false : isBusy(props.row.installedPlugin.id, 'remove'),
);
const toggleBusy = computed(() =>
  props.row.installedPlugin === undefined ? false : isBusy(props.row.installedPlugin.id, 'toggle'),
);
const running = computed(() => props.row.capability?.install.running === true);
const managed = computed(() => props.row.installedPlugin?.managed === true);
const canReinstall = computed(
  () =>
    !managed.value &&
    !props.row.capabilityRequired &&
    Boolean(props.row.installedPlugin?.originalSource),
);
const hasPendingPermissions = computed(
  () => !managed.value && props.row.installedPlugin?.uiGovernance?.hasPendingPermissions === true,
);
const rowBusy = computed(() =>
  installBusy.value || removeBusy.value || toggleBusy.value || governanceBusy.value || running.value,
);
const showInstall = computed(() => !managed.value && pluginRowShowsInstall(props.row));
const installing = computed(() => showInstall.value && (installBusy.value || running.value));
const installDisabled = computed(() =>
  managed.value ||
  rowBusy.value ||
  props.row.capabilityUnavailable ||
  props.row.cloudOnly ||
  props.row.capability?.supported === false,
);
const installLabel = computed(() => {
  if (running.value || installBusy.value) return t('settings.plugins.installing');
  if (props.row.updateAvailable) return t('settings.plugins.update');
  return t('settings.plugins.install');
});

function isBusy(id: string, action: PluginRowAction): boolean {
  return state.busy[busyKey(id, action)] === true;
}

watch(installing, (isInstalling) => {
  if (isInstalling) close();
});

const creditConfirmOpen = ref(false);
const creditProbePending = ref(false);
const { signedIn, hasCodeMembership, refreshMembership, openLogin } = useCodeMembership();

const creditDialogCopy = computed(() => {
  if (!signedIn.value) {
    return {
      message: t('settings.plugins.creditLoginMessage'),
      action: t('settings.plugins.creditLoginAction'),
    };
  }
  if (!hasCodeMembership.value) {
    return {
      message: t('settings.plugins.creditUpgradeMessage'),
      action: t('settings.plugins.creditUpgradeAction'),
    };
  }
  return {
    message: t('settings.plugins.creditInstallConfirmMessage'),
    action: t('settings.plugins.install'),
  };
});

const permissionConfirmOpen = ref(false);
const permissionProbePending = ref(false);
const permissionDialogPermissions = ref<AppPluginUiPermissions | undefined>(undefined);
const permissionDialogMode = ref<'install' | 'approve'>('install');

async function installWithPermissionCheck(): Promise<void> {
  const entry = props.row.catalogEntry;
  if (
    state.uiPluginsEnabled &&
    entry !== undefined &&
    entry.capabilityId === undefined &&
    !props.row.capabilityRequired
  ) {
    permissionProbePending.value = true;
    try {
      const preview = await loadPluginCapabilities(props.row, 'marketplace');
      if (hasDeclaredPluginUiPermissions(preview.ui?.permissions)) {
        permissionDialogPermissions.value = preview.ui?.permissions;
        permissionDialogMode.value = 'install';
        permissionConfirmOpen.value = true;
        return;
      }
    } catch {
      await install();
      return;
    } finally {
      permissionProbePending.value = false;
    }
  }
  await install();
}

async function requestInstall(): Promise<void> {
  if (
    installDisabled.value ||
    installBusy.value ||
    running.value ||
    creditProbePending.value ||
    permissionProbePending.value
  ) {
    return;
  }
  const firstInstall = props.row.installedPlugin === undefined && !props.row.updateAvailable;
  if (firstInstall && isMembershipCreditPlugin(props.row)) {
    creditProbePending.value = true;
    try {
      await refreshMembership();
    } finally {
      creditProbePending.value = false;
    }
    creditConfirmOpen.value = true;
    return;
  }
  await installWithPermissionCheck();
}

async function confirmCreditAction(): Promise<void> {
  creditConfirmOpen.value = false;
  if (!signedIn.value) {
    const rowId = props.row.id;
    openLogin({
      onSuccess: () => {
        void continueInstallAfterLogin(rowId);
      },
    });
    return;
  }
  if (!hasCodeMembership.value) {
    openUpgrade('pricing');
    return;
  }
  if (installBusy.value) return;
  await installWithPermissionCheck();
}

async function continueInstallAfterLogin(rowId: string): Promise<void> {
  await refreshMembership();
  if (disposed || props.row.id !== rowId || props.row.installedPlugin !== undefined || installDisabled.value) return;
  if (hasCodeMembership.value) {
    await installWithPermissionCheck();
    return;
  }
  creditConfirmOpen.value = true;
}

async function install(grantPermissions?: boolean): Promise<void> {
  const firstInstall = props.row.installedPlugin === undefined;
  const result = await installRow(props.row, {
    confirmStopProcesses,
    ...(grantPermissions === undefined ? {} : { grantPermissions }),
  });
  if (firstInstall && result === 'installed') emit('installed', props.row);
  if (!firstInstall || result !== 'installed') return;
  const entry = props.row.catalogEntry;
  if (entry === undefined || entry.capabilityId !== undefined) return;
  if (state.rowErrors[entry.id] !== undefined) return;
  const installed = state.installed.find((plugin) => plugin.catalogId === entry.id) ??
    state.installed.find((plugin) => plugin.id === entry.id);
  if (installed === undefined) return;
  await authorizePlugin(installed.id);
}

function openApprovePendingDialog(): void {
  const pending = props.row.installedPlugin?.uiGovernance?.pendingPermissions;
  if (!pending) return;
  permissionDialogPermissions.value = pending;
  permissionDialogMode.value = 'approve';
  permissionConfirmOpen.value = true;
}

async function confirmPermissionDialog(): Promise<void> {
  if (permissionDialogMode.value === 'approve') {
    const id = props.row.installedPlugin?.id;
    if (!id) return;
    const updated = await approvePendingPermissions(id);
    if (updated) permissionConfirmOpen.value = false;
    return;
  }
  permissionConfirmOpen.value = false;
  await install(true);
}

async function requestReinstall(): Promise<void> {
  const id = props.row.installedPlugin?.id;
  if (!id || rowBusy.value) return;
  close();
  const updated = await reinstallPlugin(id);
  if (updated?.uiGovernance?.hasPendingPermissions && updated.uiGovernance.pendingPermissions) {
    permissionDialogPermissions.value = updated.uiGovernance.pendingPermissions;
    permissionDialogMode.value = 'approve';
    permissionConfirmOpen.value = true;
  }
}

const stopProcessesConfirmOpen = ref(false);
const stopProcessesConfirmCopy = computed(() => {
  const webbridge = props.row.updateAvailable && props.row.capability?.id === 'kimi-webbridge';
  return {
    title: t(webbridge
      ? 'settings.plugins.webbridgeStopProcessesConfirmTitle'
      : 'settings.plugins.stopProcessesConfirmTitle'),
    message: t(webbridge
      ? 'settings.plugins.webbridgeStopProcessesConfirmMessage'
      : 'settings.plugins.stopProcessesConfirmMessage', { name: props.row.displayName }),
    action: t(webbridge
      ? 'settings.plugins.webbridgeStopProcessesConfirmAction'
      : 'settings.plugins.stopProcessesConfirmAction'),
  };
});
let resolveStopProcesses: ((confirmed: boolean) => void) | undefined;

function confirmStopProcesses(): Promise<boolean> {
  stopProcessesConfirmOpen.value = true;
  return new Promise((resolve) => { resolveStopProcesses = resolve; });
}

function finishStopProcessesConfirmation(confirmed: boolean): void {
  stopProcessesConfirmOpen.value = false;
  resolveStopProcesses?.(confirmed);
  resolveStopProcesses = undefined;
}

let disposed = false;

onBeforeUnmount(() => {
  disposed = true;
  finishStopProcessesConfirmation(false);
});

function enabledItems(): HTMLElement[] {
  return [
    ...(menuRef.value?.el?.querySelectorAll<HTMLElement>('.ui-menu-item:not(:disabled)') ?? []),
  ];
}

async function toggleMenu(event: MouseEvent): Promise<void> {
  returnFocus = event.currentTarget as HTMLElement;
  await toggleAnchored(event, 'right');
  if (open.value) enabledItems()[0]?.focus();
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
    returnFocus?.focus();
    return;
  }
  const items = enabledItems();
  const next = menuNavigationIndex(
    event.key,
    event.shiftKey,
    items.indexOf(document.activeElement as HTMLElement),
    items.length,
  );
  if (next === null) return;
  event.preventDefault();
  items[next]?.focus();
}

const removeConfirmOpen = ref(false);

function requestRemove(): void {
  if (props.row.installedPlugin === undefined) return;
  close();
  if (returnFocus?.isConnected) returnFocus.focus();
  removeConfirmOpen.value = true;
}

function cancelRemove(): void {
  removeConfirmOpen.value = false;
  void nextTick(() => {
    if (returnFocus?.isConnected) returnFocus.focus();
  });
}

async function removePlugin(): Promise<void> {
  const id = props.row.installedPlugin?.id;
  if (id === undefined || removeBusy.value) return;
  try {
    await remove(id);
  } finally {
    removeConfirmOpen.value = false;
    void nextTick(() => {
      if (returnFocus?.isConnected) returnFocus.focus();
    });
  }
}
</script>

<template>
  <div class="plugin-actions" @click.stop>
    <button
      v-if="hasPendingPermissions"
      type="button"
      class="plugin-actions__authorize-pill"
      :disabled="rowBusy"
      data-testid="plugin-row-authorize-btn"
      @click="openApprovePendingDialog"
    >
      {{ t('settings.plugins.authorizePermissions') }}
    </button>
    <Button
      v-if="showInstall"
      size="xs"
      :variant="installVariant ?? (row.installedPlugin ? 'secondary' : 'primary')"
      :loading="installBusy || running || permissionProbePending"
      :disabled="installDisabled"
      @click="requestInstall"
    >
      {{ installLabel }}
    </Button>
    <template v-if="row.installedPlugin && !installing">
      <Switch
        :model-value="row.installedPlugin.enabled"
        :disabled="rowBusy || managed"
        :label="t('settings.plugins.enabled')"
        @update:model-value="setEnabled(row.installedPlugin!.id, $event)"
      />
      <IconButton
        v-if="!managed"
        size="sm"
        :label="t('settings.plugins.moreActions')"
        :tooltip="t('settings.plugins.moreActions')"
        :aria-expanded="open"
        aria-haspopup="menu"
        :disabled="rowBusy"
        @click="toggleMenu"
      >
        <Icon name="dots-horizontal" size="md" />
      </IconButton>
      <Transition name="ui-menu-pop">
        <Menu
          v-if="open"
          ref="menuRef"
          class="ui-menu-floating plugin-actions__menu"
          :style="menuStyle"
          @click.stop
          @keydown="onMenuKeydown"
        >
          <MenuItem v-if="canReinstall" :disabled="rowBusy" @click="requestReinstall">
            <Icon name="refresh" size="sm" />
            {{ t('settings.plugins.reinstall') }}
          </MenuItem>
          <MenuItem danger :disabled="rowBusy || managed" @click="requestRemove">
            <Icon name="trash" size="sm" />
            {{ t('settings.plugins.remove') }}
          </MenuItem>
        </Menu>
      </Transition>
    </template>
    <PluginPermissionDialog
      :open="permissionConfirmOpen"
      :plugin-name="row.displayName"
      :icon-url="row.iconUrl"
      :permissions="permissionDialogPermissions"
      :confirm-label="
        permissionDialogMode === 'approve'
          ? t('settings.plugins.permissionApproveAction')
          : t('settings.plugins.permissionConfirmAction')
      "
      :loading="installBusy || governanceBusy"
      @confirm="confirmPermissionDialog"
      @cancel="permissionConfirmOpen = false"
    />
    <ConfirmDialog
      :open="creditConfirmOpen"
      :title="row.displayName"
      :message="creditDialogCopy.message"
      :confirm-label="creditDialogCopy.action"
      variant="primary"
      size="sm"
      panel-class="plugin-credit-dialog"
      initial-focus="confirm"
      @update:open="creditConfirmOpen = $event"
      @confirm="confirmCreditAction"
      @cancel="creditConfirmOpen = false"
    >
      <template #head>
        <div class="plugin-actions__credit-identity">
          <PluginIcon :src="row.iconUrl" size="sm" />
          <span class="plugin-actions__credit-name">{{ row.displayName }}</span>
        </div>
      </template>
    </ConfirmDialog>
    <ConfirmDialog
      :open="stopProcessesConfirmOpen"
      :title="stopProcessesConfirmCopy.title"
      :message="stopProcessesConfirmCopy.message"
      :confirm-label="stopProcessesConfirmCopy.action"
      variant="danger"
      initial-focus="cancel"
      @update:open="!$event && finishStopProcessesConfirmation(false)"
      @confirm="finishStopProcessesConfirmation(true)"
      @cancel="finishStopProcessesConfirmation(false)"
    />
    <ConfirmDialog
      :open="removeConfirmOpen"
      :title="t('settings.plugins.removeConfirmTitle')"
      :message="t('settings.plugins.removeConfirmMessage', { name: row.displayName })"
      :confirm-label="t('settings.plugins.remove')"
      :loading="removeBusy"
      variant="danger"
      initial-focus="cancel"
      @update:open="removeConfirmOpen = $event"
      @confirm="removePlugin"
      @cancel="cancelRemove"
    />
  </div>
</template>

<style scoped>
.plugin-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  padding: var(--space-4);
}

.plugin-actions__credit-identity {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

.plugin-actions__credit-name {
  color: var(--color-text);
  font-size: 14px;
  font-weight: var(--weight-medium);
  line-height: 24px;
  overflow-wrap: anywhere;
}

.plugin-actions__authorize-pill {
  height: 26px;
  padding: 0 var(--space-2-5);
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-warning-bd);
  background: var(--color-warning-soft);
  color: var(--color-warning);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  cursor: pointer;
}

.plugin-actions__authorize-pill:hover:not(:disabled) {
  border-color: var(--color-warning);
}

.plugin-actions__authorize-pill:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>

<style>
.ui-dialog.plugin-credit-dialog {
  width: min(360px, 100%);
  border-radius: 20px;
  box-shadow: var(--shadow-lg);
}

.plugin-credit-dialog .ui-dialog__head {
  align-items: center;
  gap: 8px;
  padding: 16px 16px 0;
}

.plugin-credit-dialog .ui-dialog__close {
  width: 24px;
  height: 24px;
  margin-top: 0;
}

.plugin-credit-dialog .ui-dialog__body {
  padding: 12px 16px 0;
}

.plugin-credit-dialog .confirm-dialog__message {
  font-size: 14px;
  line-height: 20px;
  color: var(--color-text);
}

.plugin-credit-dialog .ui-dialog__foot {
  gap: 8px;
  padding: 12px 16px 16px;
}

.plugin-credit-dialog .ui-dialog__foot .ui-button {
  height: 32px;
  padding: 0 10px;
  border-radius: 10px;
  font-size: 14px;
}

.plugin-credit-dialog .ui-dialog__foot .confirm-dialog__cancel {
  background: var(--color-surface-sunken);
  border-color: transparent;
  box-shadow: none;
}

.plugin-credit-dialog .ui-dialog__foot .confirm-dialog__cancel:not(:disabled):hover {
  background: var(--color-hover);
}
</style>
