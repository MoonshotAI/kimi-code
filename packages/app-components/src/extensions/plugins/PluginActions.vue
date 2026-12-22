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
import { openPluginDebugWindow, reloadPluginSandbox } from '@moonshot-ai/app-client/plugins';
import {
  openUpgrade,
  hasDeclaredPluginUiPermissions,
  isPluginVersionAhead,
} from '@moonshot-ai/app-core/lib';
import type {
  AppPluginTrustLevel,
  AppPluginUiManifest,
  AppPluginUiPermissions,
} from '@moonshot-ai/app-core/api';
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

const installBusy = computed(
  () =>
    isBusy(props.row.installId, 'install') ||
    (props.row.installedPlugin !== undefined && isBusy(props.row.installedPlugin.id, 'install')),
);
const reloadBusy = computed(() =>
  props.row.installedPlugin === undefined ? false : isBusy(props.row.installedPlugin.id, 'reload'),
);
const governanceBusy = computed(() =>
  props.row.installedPlugin === undefined
    ? false
    : isBusy(props.row.installedPlugin.id, 'governance'),
);
const removeBusy = computed(() =>
  props.row.installedPlugin === undefined ? false : isBusy(props.row.installedPlugin.id, 'remove'),
);
const toggleBusy = computed(() =>
  props.row.installedPlugin === undefined ? false : isBusy(props.row.installedPlugin.id, 'toggle'),
);
const running = computed(() => props.row.capability?.install.running === true);
const managed = computed(() => props.row.installedPlugin?.managed === true);
const isLocalPathPlugin = computed(
  () =>
    !managed.value &&
    props.row.installedPlugin?.source === 'local-path' &&
    Boolean(props.row.installedPlugin.originalSource),
);
const showInlineReload = computed(
  () =>
    !managed.value &&
    !props.row.capabilityRequired &&
    (isLocalPathPlugin.value || props.row.installedPlugin?.locallyModified === true) &&
    !installing.value,
);
const canMenuReload = computed(
  () =>
    !managed.value &&
    !props.row.capabilityRequired &&
    props.row.installedPlugin !== undefined &&
    (state.uiPluginsEnabled || isLocalPathPlugin.value),
);
const canReinstall = computed(
  () =>
    !managed.value &&
    !props.row.capabilityRequired &&
    Boolean(props.row.installedPlugin?.originalSource),
);
const canOpenDebugWindow = computed(
  () =>
    state.uiPluginsEnabled &&
    props.row.installedPlugin !== undefined &&
    !props.row.installedPlugin.managed &&
    !props.row.capabilityRequired,
);
const installedTrustLevel = computed<AppPluginTrustLevel | undefined>(
  () =>
    props.row.installedPlugin?.trustLevel ??
    props.row.installedPlugin?.uiGovernance?.trustLevel ??
    props.row.installedPlugin?.ui?.trustLevel,
);
const needsLocalProcessTrust = computed(
  () =>
    !managed.value &&
    installedTrustLevel.value === 'local-process' &&
    props.row.installedPlugin?.uiGovernance?.localProcessTrusted !== true,
);
const hasPendingPermissions = computed(
  () =>
    !managed.value &&
    (props.row.installedPlugin?.uiGovernance?.hasPendingPermissions === true ||
      needsLocalProcessTrust.value),
);
const rowBusy = computed(
  () =>
    installBusy.value ||
    reloadBusy.value ||
    removeBusy.value ||
    toggleBusy.value ||
    governanceBusy.value ||
    running.value,
);
const showInstall = computed(() => !managed.value && pluginRowShowsInstall(props.row));
const installing = computed(() => showInstall.value && (installBusy.value || running.value));
const installDisabled = computed(
  () =>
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
const permissionDialogUi = ref<AppPluginUiManifest | undefined>(undefined);
const permissionDialogTrustLevel = ref<AppPluginTrustLevel | undefined>(undefined);
const permissionDialogOverwriteWarning = ref(false);
const permissionDialogMode = ref<'install' | 'approve' | 'enable' | 'reinstall'>('install');

const hasLocalDivergence = computed(() => {
  const inst = props.row.installedPlugin;
  if (!inst) return false;
  if (inst.locallyModified === true) return true;
  return isPluginVersionAhead(inst.version, props.row.catalogEntry?.version);
});

const permissionDialogConfirmLabel = computed(() => {
  if (permissionDialogMode.value === 'reinstall') {
    return t('settings.plugins.reinstall');
  }
  if (permissionDialogMode.value === 'install') {
    if (
      permissionDialogOverwriteWarning.value &&
      !hasDeclaredPluginUiPermissions(permissionDialogPermissions.value) &&
      permissionDialogTrustLevel.value !== 'local-process'
    ) {
      return t('settings.plugins.update');
    }
    return t('settings.plugins.permissionConfirmAction');
  }
  return t('settings.plugins.permissionApproveAction');
});

async function installWithPermissionCheck(): Promise<void> {
  const entry = props.row.catalogEntry;
  const warnOverwrite = props.row.installedPlugin !== undefined && hasLocalDivergence.value;
  if (
    state.uiPluginsEnabled &&
    entry !== undefined &&
    entry.capabilityId === undefined &&
    !props.row.capabilityRequired
  ) {
    permissionProbePending.value = true;
    try {
      const preview = await loadPluginCapabilities(props.row, 'marketplace');
      const previewTrust = preview.trustLevel ?? preview.ui?.trustLevel;
      const previewWarn =
        warnOverwrite ||
        (props.row.installedPlugin !== undefined &&
          isPluginVersionAhead(props.row.installedPlugin.version, preview.target?.version));
      if (
        hasDeclaredPluginUiPermissions(preview.ui?.permissions) ||
        previewTrust === 'local-process' ||
        previewWarn
      ) {
        permissionDialogPermissions.value = preview.ui?.permissions;
        permissionDialogUi.value = preview.ui;
        permissionDialogTrustLevel.value = previewTrust;
        permissionDialogOverwriteWarning.value = previewWarn;
        permissionDialogMode.value = 'install';
        permissionConfirmOpen.value = true;
        return;
      }
    } catch {
      if (warnOverwrite) {
        permissionDialogPermissions.value = undefined;
        permissionDialogUi.value = undefined;
        permissionDialogTrustLevel.value = undefined;
        permissionDialogOverwriteWarning.value = true;
        permissionDialogMode.value = 'install';
        permissionConfirmOpen.value = true;
        return;
      }
      await install(false, false);
      return;
    } finally {
      permissionProbePending.value = false;
    }
  } else if (warnOverwrite) {
    permissionDialogPermissions.value = undefined;
    permissionDialogUi.value = undefined;
    permissionDialogTrustLevel.value = undefined;
    permissionDialogOverwriteWarning.value = true;
    permissionDialogMode.value = 'install';
    permissionConfirmOpen.value = true;
    return;
  }
  await install(
    state.uiPluginsEnabled ? true : undefined,
    state.uiPluginsEnabled ? false : undefined,
  );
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
  if (
    disposed ||
    props.row.id !== rowId ||
    props.row.installedPlugin !== undefined ||
    installDisabled.value
  ) {
    return;
  }
  if (hasCodeMembership.value) {
    await installWithPermissionCheck();
    return;
  }
  creditConfirmOpen.value = true;
}

async function install(grantPermissions?: boolean, trustLocalProcess?: boolean): Promise<void> {
  const firstInstall = props.row.installedPlugin === undefined;
  const result = await installRow(props.row, {
    confirmStopProcesses,
    ...(grantPermissions === undefined ? {} : { grantPermissions }),
    ...(trustLocalProcess === undefined ? {} : { trustLocalProcess }),
  });
  if (firstInstall && result === 'installed') emit('installed', props.row);
  if (!firstInstall || result !== 'installed') return;
  const entry = props.row.catalogEntry;
  if (entry === undefined || entry.capabilityId !== undefined) return;
  if (state.rowErrors[entry.id] !== undefined) return;
  const installed =
    state.installed.find((plugin) => plugin.catalogId === entry.id) ??
    state.installed.find((plugin) => plugin.id === entry.id);
  if (installed === undefined) return;
  await authorizePlugin(installed.id);
}

function openApprovePendingDialog(): void {
  const pending = props.row.installedPlugin?.uiGovernance?.pendingPermissions ?? {};
  permissionDialogPermissions.value = pending;
  permissionDialogUi.value = props.row.installedPlugin?.ui;
  permissionDialogTrustLevel.value = needsLocalProcessTrust.value ? 'local-process' : 'sandbox';
  permissionDialogOverwriteWarning.value = false;
  permissionDialogMode.value = 'approve';
  permissionConfirmOpen.value = true;
}

async function onToggleEnabled(nextEnabled: boolean): Promise<void> {
  const id = props.row.installedPlugin?.id;
  if (!id) return;
  if (nextEnabled && needsLocalProcessTrust.value) {
    permissionDialogPermissions.value =
      props.row.installedPlugin?.uiGovernance?.pendingPermissions ?? {};
    permissionDialogUi.value = props.row.installedPlugin?.ui;
    permissionDialogTrustLevel.value = 'local-process';
    permissionDialogOverwriteWarning.value = false;
    permissionDialogMode.value = 'enable';
    permissionConfirmOpen.value = true;
    return;
  }
  await setEnabled(id, nextEnabled);
}

async function executeReinstall(id: string): Promise<void> {
  const updated = await reinstallPlugin(id);
  const updatedTrust =
    updated?.trustLevel ?? updated?.uiGovernance?.trustLevel ?? updated?.ui?.trustLevel;
  const needsTrust =
    updatedTrust === 'local-process' && updated?.uiGovernance?.localProcessTrusted !== true;
  if (updated?.uiGovernance?.hasPendingPermissions || needsTrust) {
    permissionDialogPermissions.value = updated?.uiGovernance?.pendingPermissions ?? {};
    permissionDialogUi.value = updated?.ui;
    permissionDialogTrustLevel.value = needsTrust ? 'local-process' : 'sandbox';
    permissionDialogOverwriteWarning.value = false;
    permissionDialogMode.value = 'approve';
    permissionConfirmOpen.value = true;
  }
}

async function confirmPermissionDialog(payload?: { trustLocalProcess: boolean }): Promise<void> {
  const trustLocal = payload?.trustLocalProcess === true;
  if (permissionDialogMode.value === 'reinstall') {
    const id = props.row.installedPlugin?.id;
    permissionConfirmOpen.value = false;
    permissionDialogOverwriteWarning.value = false;
    if (id) {
      await executeReinstall(id);
    }
    return;
  }
  if (permissionDialogMode.value === 'approve') {
    const id = props.row.installedPlugin?.id;
    if (!id) return;
    const updated = await approvePendingPermissions(
      id,
      trustLocal ? { localProcessTrusted: true } : undefined,
    );
    if (updated) permissionConfirmOpen.value = false;
    return;
  }
  if (permissionDialogMode.value === 'enable') {
    const id = props.row.installedPlugin?.id;
    if (!id) return;
    const updated = await approvePendingPermissions(id, { localProcessTrusted: trustLocal });
    if (updated) {
      permissionConfirmOpen.value = false;
      await setEnabled(id, true);
    }
    return;
  }
  permissionConfirmOpen.value = false;
  permissionDialogOverwriteWarning.value = false;
  await install(
    state.uiPluginsEnabled ? true : undefined,
    permissionDialogTrustLevel.value === 'local-process'
      ? trustLocal
      : state.uiPluginsEnabled
        ? false
        : undefined,
  );
}

async function requestReload(): Promise<void> {
  const id = props.row.installedPlugin?.id;
  if (!id || rowBusy.value) return;
  close();
  await reloadPluginSandbox(id);
}

async function requestOpenDebugWindow(): Promise<void> {
  const id = props.row.installedPlugin?.id;
  if (!id || rowBusy.value) return;
  close();
  await openPluginDebugWindow({
    pluginId: id,
    pluginName: props.row.displayName,
  });
}

async function requestReinstall(): Promise<void> {
  const id = props.row.installedPlugin?.id;
  if (!id || rowBusy.value) return;
  close();
  if (props.row.installedPlugin?.locallyModified === true) {
    permissionDialogPermissions.value = undefined;
    permissionDialogUi.value = undefined;
    permissionDialogTrustLevel.value = undefined;
    permissionDialogOverwriteWarning.value = true;
    permissionDialogMode.value = 'reinstall';
    permissionConfirmOpen.value = true;
    return;
  }
  await executeReinstall(id);
}

const stopProcessesConfirmOpen = ref(false);
const stopProcessesConfirmCopy = computed(() => {
  const webbridge = props.row.updateAvailable && props.row.capability?.id === 'kimi-webbridge';
  return {
    title: t(
      webbridge
        ? 'settings.plugins.webbridgeStopProcessesConfirmTitle'
        : 'settings.plugins.stopProcessesConfirmTitle',
    ),
    message: t(
      webbridge
        ? 'settings.plugins.webbridgeStopProcessesConfirmMessage'
        : 'settings.plugins.stopProcessesConfirmMessage',
      { name: props.row.displayName },
    ),
    action: t(
      webbridge
        ? 'settings.plugins.webbridgeStopProcessesConfirmAction'
        : 'settings.plugins.stopProcessesConfirmAction',
    ),
  };
});
let resolveStopProcesses: ((confirmed: boolean) => void) | undefined;

function confirmStopProcesses(): Promise<boolean> {
  stopProcessesConfirmOpen.value = true;
  return new Promise((resolve) => {
    resolveStopProcesses = resolve;
  });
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
const deleteDataOnRemove = ref(false);

function requestRemove(): void {
  if (props.row.installedPlugin === undefined) return;
  close();
  if (returnFocus?.isConnected) returnFocus.focus();
  deleteDataOnRemove.value = false;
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
    if (deleteDataOnRemove.value) {
      await remove(id, { deleteData: true });
    } else {
      await remove(id);
    }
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
      v-if="showInlineReload"
      size="xs"
      variant="secondary"
      :loading="reloadBusy"
      :disabled="rowBusy"
      data-testid="plugin-reload-btn"
      @click="requestReload"
    >
      <Icon name="refresh" size="sm" />
      {{ reloadBusy ? t('settings.plugins.reloadingPlugin') : t('settings.plugins.reloadPlugin') }}
    </Button>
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
        @update:model-value="onToggleEnabled($event)"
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
          <MenuItem
            v-if="canMenuReload"
            :disabled="rowBusy"
            data-testid="plugin-menu-reload"
            @click="requestReload"
          >
            <Icon name="refresh" size="sm" />
            {{ t('settings.plugins.reloadPlugin') }}
          </MenuItem>
          <MenuItem
            v-if="canOpenDebugWindow"
            :disabled="rowBusy"
            data-testid="plugin-menu-debug-window"
            @click="requestOpenDebugWindow"
          >
            <Icon name="terminal" size="sm" />
            {{ t('settings.plugins.openDebugWindow') }}
          </MenuItem>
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
      :ui="permissionDialogUi"
      :trust-level="permissionDialogTrustLevel"
      :overwrite-warning="permissionDialogOverwriteWarning"
      :confirm-label="permissionDialogConfirmLabel"
      :loading="installBusy || governanceBusy"
      @confirm="confirmPermissionDialog"
      @cancel="permissionConfirmOpen = false; permissionDialogOverwriteWarning = false"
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
      :checkbox-label="t('settings.plugins.removeDeleteDataCheck')"
      :checked="deleteDataOnRemove"
      :loading="removeBusy"
      variant="danger"
      initial-focus="cancel"
      @update:open="removeConfirmOpen = $event"
      @update:checked="deleteDataOnRemove = $event"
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
