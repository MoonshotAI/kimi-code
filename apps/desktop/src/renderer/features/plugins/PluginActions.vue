<script setup lang="ts">
import { computed, nextTick, ref, toRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Button,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  Spinner,
  Tooltip,
} from '../../ui';
import {
  beginForegroundPluginInstallFlow,
  canReinstallBrokenPlugin,
  isCapabilityRepairNeeded,
  pluginRowShowsInstall,
  usePlugins,
  useMcpAuthorization,
  useCodeMembership,
  type PluginRowAction,
  type PluginViewModel,
  pluginOriginOf,
  trackExtensionManageItemAction,
  showRetryToast as showActionRetryToast,
  showSuccessToast,
  pluginUnsupportedTooltip,
  usePluginInstallFlow,
} from '../../client/composables';
import { openPluginDebugWindow, reloadPluginSandbox } from '../../client/plugins';
import {
  copyTextToClipboard,
  doesPluginHavePendingApproval,
  doesPluginNeedInitialApproval,
  hasDeclaredPluginUiPermissions,
  isPluginLocalProcessUntrusted,
} from '../../core/lib';
import type { AppPluginSummary, AppPluginUiPermissions } from '../../core/api';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import ConfirmDialog from '../dialogs/ConfirmDialog.vue';
import EnableSwitch from './EnableSwitch.vue';
import ItemIcon from './ItemIcon.vue';
import PluginOverwriteDialog from './PluginOverwriteDialog.vue';
import PluginPermissionDialog from './PluginPermissionDialog.vue';
import './pluginsMenu.css';
import './pluginsRow.css';

const props = withDefaults(defineProps<{
  row: PluginViewModel;
  surface?: 'marketplace' | 'installed' | 'detail';
  hasAction?: boolean;
}>(), {
  surface: 'installed',
  hasAction: false,
});
const emit = defineEmits<{ installed: [row: PluginViewModel]; details: [] }>();
const { t, locale } = useI18n();
const plugins = usePlugins({ locale });
const { state, remove, setEnabled, reinstallPlugin, approvePendingPermissions, busyKey } = plugins;
const { authorizePlugin } = useMcpAuthorization();
const membership = useCodeMembership();

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, toggleMenu, onMenuKeydown, restoreFocus, close } = useAnchoredMenu(menuRef);

const installBusy = computed(() =>
  isBusy(props.row.installId, 'install') ||
  (props.row.installedPlugin !== undefined && isBusy(props.row.installedPlugin.id, 'install')),
);
const reloadBusy = computed(() =>
  props.row.installedPlugin === undefined ? false : isBusy(props.row.installedPlugin.id, 'reload'),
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
const broken = computed(() => props.row.installedPlugin?.state === 'error');
const reinstallable = computed(() => canReinstallBrokenPlugin(props.row));
const repairNeeded = computed(() => isCapabilityRepairNeeded(props.row));
const rowBusy = computed(() =>
  installBusy.value ||
  reloadBusy.value ||
  removeBusy.value ||
  toggleBusy.value ||
  governanceBusy.value ||
  running.value,
);
const isLocalPathPlugin = computed(() =>
  !managed.value &&
  props.row.installedPlugin?.source === 'local-path' &&
  Boolean(props.row.installedPlugin.originalSource),
);
const canManageUiRuntime = computed(() =>
  props.row.installedPlugin !== undefined &&
  !managed.value &&
  !props.row.capabilityRequired,
);
const canMenuReload = computed(() =>
  canManageUiRuntime.value && (state.uiPluginsEnabled || isLocalPathPlugin.value),
);
const canOpenDebugWindow = computed(() => canManageUiRuntime.value && state.uiPluginsEnabled);
const canReinstall = computed(() =>
  canManageUiRuntime.value && Boolean(props.row.installedPlugin?.originalSource),
);
const showInlineReload = computed(() =>
  canManageUiRuntime.value &&
  props.surface !== 'marketplace' &&
  (isLocalPathPlugin.value || props.row.installedPlugin?.locallyModified === true),
);
const needsLocalProcessTrust = computed(() =>
  isPluginLocalProcessUntrusted(props.row.installedPlugin),
);
const hasPendingPermissions = computed(() =>
  !broken.value && doesPluginHavePendingApproval(props.row.installedPlugin),
);
const needsInitialApproval = computed(() =>
  !broken.value && doesPluginNeedInitialApproval(props.row.installedPlugin),
);
const hideSwitchForInitialApproval = computed(() =>
  needsInitialApproval.value && props.surface !== 'marketplace',
);
const showAuthorizeButton = computed(() =>
  props.surface !== 'marketplace' &&
  !broken.value &&
  (needsInitialApproval.value ||
    (hasPendingPermissions.value && props.row.installedPlugin?.enabled === true)),
);
const authorizeButtonLabel = computed(() =>
  needsInitialApproval.value
    ? t('settings.plugins.authorizeAndEnable')
    : t('settings.plugins.authorizePermissions'),
);
const showInstall = computed(() =>
  !managed.value &&
  (reinstallable.value || (!broken.value && (props.surface === 'detail' || !props.hasAction))) &&
  pluginRowShowsInstall(props.row),
);
const installing = computed(() => showInstall.value && (installBusy.value || running.value));
const showInstalledMark = computed(() =>
  props.surface === 'marketplace' &&
  props.row.installedPlugin !== undefined &&
  !installing.value &&
  !showInstall.value &&
  !broken.value &&
  !props.hasAction,
);
const installDisabled = computed(() =>
  managed.value ||
  rowBusy.value ||
  props.row.capabilityUnavailable ||
  props.row.cloudOnly ||
  props.row.capability?.supported === false,
);
const showDisabledInstall = computed(() =>
  showInstall.value && installDisabled.value && !rowBusy.value,
);
const unsupportedTooltip = computed(() => pluginUnsupportedTooltip(props.row, t));
const showUnsupportedInstall = computed(() =>
  unsupportedTooltip.value !== undefined &&
  !managed.value &&
  props.row.installedPlugin === undefined &&
  !installing.value &&
  (props.surface === 'marketplace' || props.surface === 'detail'),
);
const installLabel = computed(() => {
  if (running.value || installBusy.value) return t('settings.plugins.installing');
  if (reinstallable.value) return t('plugins.reinstall');
  if (repairNeeded.value) return t('plugins.repair');
  if (props.row.updateAvailable) return t('settings.plugins.update');
  return t('settings.plugins.install');
});
const switchDisabled = computed(() => rowBusy.value || managed.value || broken.value);
const switchTooltip = computed(() => {
  if (managed.value) return t('plugins.managedSwitchTooltip');
  return props.row.installedPlugin?.enabled === true
    ? t('plugins.clickToDisable')
    : t('plugins.clickToEnable');
});
const hasTrailingControls = computed(() => props.hasAction || showInstall.value || broken.value);

function isBusy(id: string, action: PluginRowAction): boolean {
  return state.busy[busyKey(id, action)] === true;
}

const {
  creditConfirmOpen,
  creditProbePending,
  creditDialogCopy,
  cancelCreditGate,
  confirmCreditAction,
  requestInstall,
  stopProcessesConfirmOpen,
  stopProcessesConfirmCopy,
  finishStopProcessesConfirmation,
  overwriteDialogOpen,
  overwriteComparison,
  confirmOverwrite,
  cancelOverwrite,
  permissionProbePending,
  permissionDialog,
  openPermissionDialog,
  closePermissionDialog,
  confirmPermissionInstall,
} = usePluginInstallFlow({
  row: toRef(props, 'row'),
  installDisabled,
  installBusy,
  running,
  plugins,
  authorizePlugin,
  membership,
  onInstalled: (installedRow) => emit('installed', installedRow),
});

const marketplaceInstalling = computed(() =>
  props.surface === 'marketplace' &&
  (installing.value || creditProbePending.value || permissionProbePending.value),
);
const canUninstall = computed(() => props.row.installedPlugin !== undefined && !managed.value);
const showViewDetailsItem = computed(() =>
  props.surface === 'marketplace' ||
  (props.surface === 'installed' && props.row.installedPlugin !== undefined),
);
const hasMenuItems = computed(() =>
  showViewDetailsItem.value || Boolean(props.row.shareLink) || canUninstall.value,
);
const showMoreActions = computed(() =>
  hasMenuItems.value && !installing.value && !marketplaceInstalling.value,
);

watch(showMoreActions, (visible) => {
  if (!visible) close();
});

const removeConfirmOpen = ref(false);
const deleteDataOnRemove = ref(false);

const permissionDialogConfirmLabel = computed(() => {
  if (permissionDialog.mode === 'reinstall') return t('settings.plugins.reinstall');
  if (permissionDialog.mode === 'install') {
    if (
      permissionDialog.overwriteWarning &&
      !hasDeclaredPluginUiPermissions(permissionDialog.permissions) &&
      permissionDialog.trustLevel !== 'local-process'
    ) {
      return t('settings.plugins.update');
    }
    return t('settings.plugins.permissionConfirmAction');
  }
  if (permissionDialog.mode === 'enable') return t('settings.plugins.authorizeAndEnable');
  return t('settings.plugins.permissionApproveAction');
});

function resolvePendingPermissionsForDialog(
  installed: AppPluginSummary,
  initial: boolean,
): AppPluginUiPermissions {
  const gov = installed.uiGovernance;
  if (gov !== undefined) {
    if (hasDeclaredPluginUiPermissions(gov.pendingPermissions)) {
      return gov.pendingPermissions;
    }
    return initial ? gov.declaredPermissions : {};
  }
  return installed.ui?.permissions ?? {};
}

function openApprovePendingDialog(): void {
  const installed = props.row.installedPlugin;
  if (installed === undefined) return;
  const initial = needsInitialApproval.value;
  openPermissionDialog(initial ? 'enable' : 'approve', {
    permissions: resolvePendingPermissionsForDialog(installed, initial),
    ui: initial ? installed.ui : undefined,
    trustLevel: needsLocalProcessTrust.value ? 'local-process' : 'sandbox',
  });
}

async function executeReinstall(id: string): Promise<void> {
  const releaseFlow =
    typeof beginForegroundPluginInstallFlow === 'function'
      ? beginForegroundPluginInstallFlow()
      : () => {};
  try {
    const updated = await reinstallPlugin(id);
    if (updated === undefined) return;
    const needsTrust = isPluginLocalProcessUntrusted(updated);
    if (doesPluginHavePendingApproval(updated)) {
      const initial = doesPluginNeedInitialApproval(updated);
      openPermissionDialog(initial ? 'enable' : 'approve', {
        permissions: resolvePendingPermissionsForDialog(updated, initial),
        ui: initial ? updated.ui : undefined,
        trustLevel: needsTrust ? 'local-process' : 'sandbox',
      });
    }
  } finally {
    releaseFlow();
  }
}

async function confirmPermissionDialog(payload?: { trustLocalProcess: boolean }): Promise<void> {
  const trustLocal = payload?.trustLocalProcess === true;
  const id = props.row.installedPlugin?.id;
  if (permissionDialog.mode === 'install') {
    await confirmPermissionInstall(payload);
    return;
  }
  if (permissionDialog.mode === 'reinstall') {
    closePermissionDialog();
    if (id) await executeReinstall(id);
    return;
  }
  if (!id) return;
  const governanceOpts =
    permissionDialog.trustLevel === 'local-process'
      ? { localProcessTrusted: trustLocal }
      : undefined;
  if (permissionDialog.mode === 'approve') {
    const updated = await approvePendingPermissions(id, governanceOpts);
    if (updated) closePermissionDialog();
    return;
  }
  const updated = await approvePendingPermissions(id, governanceOpts);
  if (updated === undefined) return;
  closePermissionDialog();
  if (props.row.installedPlugin?.enabled !== true) {
    await onToggle(true);
  }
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
  await openPluginDebugWindow({ pluginId: id, pluginName: props.row.displayName });
}

async function requestReinstall(): Promise<void> {
  const id = props.row.installedPlugin?.id;
  if (!id || rowBusy.value) return;
  close();
  if (props.row.installedPlugin?.locallyModified === true) {
    openPermissionDialog('reinstall', { overwriteWarning: true });
    return;
  }
  await executeReinstall(id);
}

function onSwitchChange(enabled: boolean): void {
  const installed = props.row.installedPlugin;
  if (enabled && hasPendingPermissions.value && installed !== undefined) {
    const initial = needsInitialApproval.value;
    openPermissionDialog('enable', {
      permissions: resolvePendingPermissionsForDialog(installed, initial),
      ui: initial ? installed.ui : undefined,
      trustLevel: needsLocalProcessTrust.value ? 'local-process' : 'sandbox',
    });
    return;
  }
  void onToggle(enabled);
}

async function copyShareLink(): Promise<void> {
  const link = props.row.shareLink;
  if (link === undefined) return;
  close();
  if (await copyTextToClipboard(link)) {
    showSuccessToast(t('plugins.shareLinkCopied'));
    return;
  }
  showActionRetryToast(t('plugins.shareLinkCopyFailed'), t('plugins.retry'), copyShareLink);
}

function viewDetails(): void {
  close();
  emit('details');
}

async function onToggle(enabled: boolean): Promise<void> {
  const plugin = props.row.installedPlugin;
  if (plugin === undefined || broken.value) return;
  await setEnabled(plugin.id, enabled);
  if (state.rowErrors[plugin.id] === undefined) return;
  state.rowErrors[plugin.id] = undefined;
  showActionRetryToast(
    t(enabled ? 'plugins.enableFailed' : 'plugins.disableFailed'),
    t('plugins.retry'),
    () => onToggle(enabled),
  );
}

function requestRemove(): void {
  if (props.row.installedPlugin === undefined) return;
  close();
  restoreFocus();
  deleteDataOnRemove.value = false;
  removeConfirmOpen.value = true;
}

function cancelRemove(): void {
  removeConfirmOpen.value = false;
  void nextTick(restoreFocus);
}

async function removePlugin(): Promise<void> {
  const id = props.row.installedPlugin?.id;
  if (id === undefined || removeBusy.value) return;
  try {
    if (deleteDataOnRemove.value) await remove(id, { deleteData: true });
    else await remove(id);
    const error = state.rowErrors[id];
    trackExtensionManageItemAction({
      objectType: 'plugin',
      targetId: id,
      origin: pluginOriginOf(props.row),
      outcome: error === undefined ? 'ok' : 'error',
    });
    if (error === undefined) {
      showSuccessToast(t('plugins.uninstallSucceeded', { name: props.row.displayName }));
      return;
    }
    state.rowErrors[id] = undefined;
    showActionRetryToast(t('plugins.uninstallFailed'), t('plugins.retry'), removePlugin);
  } finally {
    removeConfirmOpen.value = false;
    void nextTick(restoreFocus);
  }
}
</script>

<template>
  <div class="plugin-actions" :class="`plugin-actions--${surface}`" @click.stop>
    <span
      v-if="marketplaceInstalling"
      class="plugin-actions__installing"
      role="status"
      :aria-label="t('settings.plugins.installing')"
    >
      <Spinner size="sm" />
    </span>
    <Button
      v-else-if="installing"
      size="xs"
      variant="secondary"
      class="plugin-actions__item"
      loading
      disabled
      :aria-label="installLabel"
    >
      {{ '' }}
    </Button>
    <template v-else>
      <template v-if="row.installedPlugin">
        <span
          v-if="showInlineReload"
          :class="surface === 'detail' ? 'plugin-actions__item plugin-actions__slot' : 'ext-reveal'"
        >
          <Button
            v-if="surface === 'detail'"
            size="xs"
            variant="secondary"
            :loading="reloadBusy"
            :disabled="rowBusy"
            data-testid="plugin-reload-btn"
            @click="requestReload"
          >
            {{ reloadBusy ? t('settings.plugins.reloadingPlugin') : t('settings.plugins.reloadPlugin') }}
          </Button>
          <IconButton
            v-else
            size="sm"
            :label="t('settings.plugins.reloadPlugin')"
            :tooltip="t('settings.plugins.reloadPlugin')"
            :disabled="rowBusy"
            data-testid="plugin-reload-btn"
            @click="requestReload"
          >
            <Icon name="refresh" size="md" />
          </IconButton>
        </span>
      </template>
      <span
        v-if="showMoreActions"
        :class="surface === 'detail' ? 'plugin-actions__item' : 'ext-reveal'"
      >
        <IconButton
          size="sm"
          :label="t('settings.plugins.moreActions')"
          :tooltip="t('settings.plugins.moreActions')"
          :pressed="open"
          :aria-expanded="open"
          aria-haspopup="menu"
          :disabled="rowBusy"
          @click="toggleMenu"
        >
          <Icon name="dots-horizontal" size="md" />
        </IconButton>
      </span>
      <template v-if="row.installedPlugin">
        <span v-if="surface === 'detail' && $slots.action" class="plugin-actions__item plugin-actions__slot">
          <slot name="action" />
        </span>
        <Button
          v-if="showInstall && surface === 'detail'"
          size="xs"
          variant="secondary"
          class="plugin-actions__item"
          :disabled="installDisabled"
          @click="requestInstall"
        >
          {{ installLabel }}
        </Button>
        <span
          v-if="showInstalledMark"
          class="plugin-actions__installed plugin-actions__item"
          role="img"
          :aria-label="t('plugins.installedBadge')"
        >
          <Icon name="check" size="sm" />
        </span>
        <span v-if="broken" class="plugin-actions__item plugin-actions__broken">
          <Tooltip :text="t('plugins.pluginBrokenTooltip')" placement="bottom" arrow>
            <span
              class="plugin-actions__broken-icon"
              role="img"
              tabindex="0"
              :aria-label="t('plugins.pluginBrokenTooltip')"
            >
              <Icon name="exclamation" size="md" />
            </span>
          </Tooltip>
        </span>
        <span v-if="showAuthorizeButton" class="plugin-actions__item plugin-actions__slot">
          <Button
            size="xs"
            variant="secondary"
            class="plugin-actions__authorize"
            :disabled="rowBusy"
            data-testid="plugin-row-authorize-btn"
            @click="openApprovePendingDialog"
          >
            {{ authorizeButtonLabel }}
          </Button>
        </span>
        <span
          v-if="!hideSwitchForInitialApproval"
          :class="surface === 'marketplace'
            ? ['ext-reveal', { 'ext-reveal--gap-start': showMoreActions || hasTrailingControls }]
            : 'plugin-actions__item plugin-actions__switch'"
        >
          <EnableSwitch
            :model-value="broken ? false : row.installedPlugin.enabled"
            :disabled="switchDisabled"
            :label="t('settings.plugins.enabled')"
            :tooltip="switchTooltip"
            @update:model-value="onSwitchChange"
          />
        </span>
        <span
          v-if="surface === 'detail' && managed && !showMoreActions"
          class="plugin-actions__item plugin-actions__spacer"
          aria-hidden="true"
        />
        <Button
          v-if="showInstall && surface !== 'detail'"
          size="xs"
          variant="secondary"
          class="plugin-actions__item"
          :disabled="installDisabled"
          @click="requestInstall"
        >
          {{ installLabel }}
        </Button>
        <span v-if="surface !== 'detail' && $slots.action" class="plugin-actions__item plugin-actions__slot">
          <slot name="action" />
        </span>
      </template>
      <template v-else>
        <Tooltip
          v-if="showUnsupportedInstall && surface === 'detail'"
          :text="unsupportedTooltip ?? ''"
          placement="bottom"
          arrow
        >
          <span
            class="plugin-actions__disabled-install"
            :class="{ 'plugin-actions__item': showMoreActions }"
            tabindex="0"
          >
            <Button size="xs" variant="primary" disabled tabindex="-1">
              {{ t('settings.plugins.install') }}
            </Button>
          </span>
        </Tooltip>
        <span
          v-else-if="showUnsupportedInstall"
          class="ext-reveal"
          :class="{ 'ext-reveal--gap-start': showMoreActions }"
        >
          <Tooltip :text="unsupportedTooltip ?? ''" placement="bottom" arrow>
            <span
              class="plugin-actions__unsupported"
              role="img"
              tabindex="0"
              :aria-label="unsupportedTooltip"
            >
              <Icon name="ban" size="md" />
            </span>
          </Tooltip>
        </span>
        <Button
          v-else-if="surface !== 'marketplace' && showInstall"
          size="xs"
          :variant="surface === 'detail' ? 'primary' : 'secondary'"
          :class="{ 'plugin-actions__item': showMoreActions }"
          :loading="installBusy || running || creditProbePending || permissionProbePending"
          :disabled="installDisabled"
          :aria-label="installBusy || running ? installLabel : undefined"
          @click="requestInstall"
        >
          {{ installBusy || running ? '' : installLabel }}
        </Button>
        <Button
          v-else-if="showDisabledInstall"
          size="xs"
          variant="secondary"
          :class="{ 'plugin-actions__item': showMoreActions }"
          disabled
        >
          {{ installLabel }}
        </Button>
        <span
          v-else-if="showInstall"
          class="ext-reveal"
          :class="{ 'ext-reveal--gap-start': showMoreActions }"
        >
          <IconButton
            size="sm"
            class="plugin-actions__quick-install"
            :label="t('settings.plugins.install')"
            @click="requestInstall"
          >
            <Icon name="plus" size="md" />
          </IconButton>
        </span>
      </template>
    </template>
    <template v-if="showMoreActions">
      <Transition name="ui-menu-pop">
        <Menu
          v-if="open"
          ref="menuRef"
          class="ui-menu-floating ext-menu plugin-actions__menu"
          :style="menuStyle"
          @click.stop
          @keydown="onMenuKeydown"
        >
          <MenuItem v-if="showViewDetailsItem" :disabled="rowBusy" @click="viewDetails">
            <Icon name="info" size="sm" />
            {{ t('plugins.viewDetails') }}
          </MenuItem>
          <MenuItem
            v-if="row.shareLink"
            :disabled="rowBusy"
            data-testid="plugin-menu-copy-share-link"
            @click="copyShareLink"
          >
            <Icon name="link" size="sm" />
            {{ t('plugins.copyShareLink') }}
          </MenuItem>
          <template v-if="canUninstall">
            <MenuItem v-if="showViewDetailsItem || row.shareLink" separator />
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
            <MenuItem v-if="canMenuReload || canOpenDebugWindow || canReinstall" separator />
            <MenuItem danger :disabled="rowBusy" @click="requestRemove">
              <Icon name="trash" size="sm" />
              {{ t('plugins.uninstallPlugin') }}
            </MenuItem>
          </template>
        </Menu>
      </Transition>
    </template>
    <ConfirmDialog
      :open="creditConfirmOpen"
      :title="row.displayName"
      :message="creditDialogCopy.message"
      :confirm-label="creditDialogCopy.action"
      variant="primary"
      size="sm"
      panel-class="ext-dialog plugin-credit-dialog"
      initial-focus="confirm"
      @update:open="(value) => { if (!value) cancelCreditGate(); }"
      @confirm="confirmCreditAction"
      @cancel="cancelCreditGate"
    >
      <template #head>
        <div class="plugin-actions__credit-identity">
          <ItemIcon :src="row.iconUrl" size="sm" />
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
      size="sm"
      panel-class="ext-dialog"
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
      :checkbox-label="state.uiPluginsEnabled ? t('settings.plugins.removeDeleteDataCheck') : undefined"
      :checked="deleteDataOnRemove"
      :loading="removeBusy"
      variant="danger"
      panel-class="ext-dialog"
      initial-focus="cancel"
      @update:open="removeConfirmOpen = $event"
      @update:checked="deleteDataOnRemove = $event"
      @confirm="removePlugin"
      @cancel="cancelRemove"
    />
    <PluginPermissionDialog
      :open="permissionDialog.open"
      :plugin-name="row.displayName"
      :icon-url="row.iconUrl"
      :permissions="permissionDialog.permissions"
      :ui="permissionDialog.ui"
      :trust-level="permissionDialog.trustLevel"
      :overwrite-warning="permissionDialog.overwriteWarning"
      :confirm-label="permissionDialogConfirmLabel"
      :loading="installBusy || governanceBusy"
      @confirm="confirmPermissionDialog"
      @cancel="closePermissionDialog"
    />
    <PluginOverwriteDialog
      :open="overwriteDialogOpen"
      :comparison="overwriteComparison"
      :busy="installBusy || running"
      @confirm="confirmOverwrite"
      @cancel="cancelOverwrite"
    />
  </div>
</template>

<style scoped>
.plugin-actions {
  display: flex;
  align-items: center;
  gap: 0;
  flex: none;
  padding: var(--space-4);
}

.plugin-actions__item {
  margin-left: var(--space-2);
}

.plugin-actions__slot,
.plugin-actions__switch,
.plugin-actions__broken {
  display: inline-flex;
  align-items: center;
  flex: none;
}

.plugin-actions__broken-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  color: var(--color-danger);
  cursor: default;
}

.plugin-actions__spacer {
  flex: none;
  width: 26px;
  height: 26px;
}

.plugin-actions__credit-identity {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.plugin-actions__credit-name {
  color: var(--color-text);
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: 24px;
  overflow-wrap: anywhere;
}

.plugin-actions--marketplace {
  min-height: 26px;
}

.plugin-actions__installing,
.plugin-actions__installed {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: var(--radius-sm);
}

.plugin-actions__installing {
  background: var(--color-fill-1);
  color: var(--color-text-quaternary);
}

.plugin-actions__installed {
  color: var(--color-success);
}

.plugin-actions__installed :deep(svg) {
  width: 16px;
  height: 16px;
}

.plugin-actions__unsupported {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: var(--radius-md);
  color: var(--color-text-quaternary);
  cursor: not-allowed;
}

.plugin-actions__unsupported :deep(svg) {
  width: 18px;
  height: 18px;
}

.plugin-actions__disabled-install {
  display: inline-flex;
  border-radius: var(--radius-md);
  cursor: not-allowed;
}

</style>

<style>
.ui-dialog.plugin-credit-dialog {
  width: min(360px, 100%);
  border-radius: var(--radius-2xl);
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
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text);
}

.plugin-credit-dialog .ui-dialog__foot {
  gap: 8px;
  padding: 16px;
}
</style>
