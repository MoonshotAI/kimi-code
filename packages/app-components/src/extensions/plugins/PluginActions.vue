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
import { toast } from '@moonshot-ai/app-client/client';
import { openUpgrade } from '@moonshot-ai/app-core/lib';
import { useAnchoredMenu } from '../../composables/useAnchoredMenu';
import ConfirmDialog from '../../dialogs/ConfirmDialog.vue';
import ExtensionIcon from '../ExtensionIcon.vue';
import { trackMarketplaceInstallResult, trackPluginManageAction } from '../extensionsTelemetry';
import '../extensionsMenu.css';

const props = defineProps<{
  row: PluginViewModel;
  installVariant?: 'primary' | 'secondary';
  hideDetails?: boolean;
}>();
const emit = defineEmits<{ installed: [row: PluginViewModel]; details: [] }>();
const { t } = useI18n();
const { state, rows, installRow, remove, setEnabled, refresh, busyKey } = usePlugins();
const { authorizePlugin } = useMcpAuthorization();

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, toggleMenu, onMenuKeydown, restoreFocus, close } = useAnchoredMenu(menuRef);

const installBusy = computed(() => isBusy(props.row.installId, 'install'));
const removeBusy = computed(() =>
  props.row.installedPlugin === undefined ? false : isBusy(props.row.installedPlugin.id, 'remove'),
);
const toggleBusy = computed(() =>
  props.row.installedPlugin === undefined ? false : isBusy(props.row.installedPlugin.id, 'toggle'),
);
const running = computed(() => props.row.capability?.install.running === true);
const managed = computed(() => props.row.installedPlugin?.managed === true);
const rowBusy = computed(() =>
  installBusy.value || removeBusy.value || toggleBusy.value || running.value,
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

async function requestInstall(): Promise<void> {
  if (installDisabled.value || installBusy.value || running.value || creditProbePending.value) return;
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
  await install();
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
  await install();
}

async function continueInstallAfterLogin(rowId: string): Promise<void> {
  await refreshMembership();
  if (disposed || props.row.id !== rowId || props.row.installedPlugin !== undefined || installDisabled.value) return;
  if (hasCodeMembership.value) {
    await install();
    return;
  }
  creditConfirmOpen.value = true;
}

async function install(): Promise<void> {
  const firstInstall = props.row.installedPlugin === undefined;
  const result = await installRow(props.row, { confirmStopProcesses });
  if (firstInstall && props.row.catalogEntry !== undefined) {
    trackMarketplaceInstallResult(
      props.row,
      result === 'installed' ? 'success' : 'failed',
      state.rowErrors[props.row.catalogEntry.id],
    );
  }
  if (firstInstall && result === 'installed') {
    emit('installed', props.row);
    toast({
      layout: 'bar',
      mode: 'replace',
      variant: 'success',
      title: t('extensions.installSucceeded'),
      duration: 3_000,
    });
  }
  if (!firstInstall || result !== 'installed') return;
  const entry = props.row.catalogEntry;
  if (entry === undefined || entry.capabilityId !== undefined) return;
  if (state.rowErrors[entry.id] !== undefined) return;
  const installed = state.installed.find((plugin) => plugin.catalogId === entry.id) ??
    state.installed.find((plugin) => plugin.id === entry.id);
  if (installed === undefined) return;
  await authorizePlugin(installed.id);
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

const removeConfirmOpen = ref(false);

function viewDetails(): void {
  close();
  emit('details');
}

const checkingUpdates = ref(false);

async function checkUpdates(): Promise<void> {
  close();
  restoreFocus();
  if (checkingUpdates.value) return;
  checkingUpdates.value = true;
  try {
    await refresh(true);
    const current = rows.value.find((item) => item.id === props.row.id);
    const version = current?.updateAvailable ? current.catalogEntry?.version : undefined;
    toast({
      layout: 'bar',
      mode: 'replace',
      title: version !== undefined
        ? t('extensions.updateAvailableToast', { version })
        : t('extensions.noUpdateAvailableToast'),
      duration: 3_000,
    });
  } finally {
    checkingUpdates.value = false;
  }
}

async function onToggle(enabled: boolean): Promise<void> {
  const plugin = props.row.installedPlugin;
  if (plugin === undefined) return;
  await setEnabled(plugin.id, enabled);
  if (state.rowErrors[plugin.id] === undefined) {
    trackPluginManageAction(props.row, enabled ? 'enable' : 'disable');
  }
}

function requestRemove(): void {
  if (props.row.installedPlugin === undefined) return;
  close();
  restoreFocus();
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
    await remove(id);
    if (state.rowErrors[id] === undefined) {
      trackPluginManageAction(props.row, 'remove');
      toast({
        layout: 'bar',
        mode: 'replace',
        variant: 'success',
        title: t('extensions.uninstallSucceeded'),
        duration: 3_000,
      });
    }
  } finally {
    removeConfirmOpen.value = false;
    void nextTick(restoreFocus);
  }
}
</script>

<template>
  <div class="plugin-actions" @click.stop>
    <Button
      v-if="showInstall"
      size="xs"
      :variant="installVariant ?? (row.installedPlugin ? 'secondary' : 'primary')"
      :loading="installBusy || running"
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
        @update:model-value="onToggle"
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
          class="ui-menu-floating ext-menu plugin-actions__menu"
          :style="menuStyle"
          @click.stop
          @keydown="onMenuKeydown"
        >
          <MenuItem v-if="!hideDetails" :disabled="rowBusy" @click="viewDetails">
            {{ t('extensions.viewDetails') }}
          </MenuItem>
          <MenuItem :disabled="rowBusy || checkingUpdates" @click="checkUpdates">
            {{ t('extensions.checkUpdates') }}
          </MenuItem>
          <MenuItem separator />
          <MenuItem danger :disabled="rowBusy || managed" @click="requestRemove">
            {{ t('settings.plugins.remove') }}
          </MenuItem>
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
      @update:open="creditConfirmOpen = $event"
      @confirm="confirmCreditAction"
      @cancel="creditConfirmOpen = false"
    >
      <template #head>
        <div class="plugin-actions__credit-identity">
          <ExtensionIcon :src="row.iconUrl" size="sm" />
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
      :loading="removeBusy"
      variant="danger"
      panel-class="ext-dialog"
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
