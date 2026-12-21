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
} from '@moonshot-ai/app-ui';
import {
  pluginRowShowsInstall,
  usePlugins,
  useMcpAuthorization,
  useCodeMembership,
  type PluginRowAction,
  type PluginViewModel,
  pluginOriginOf,
  trackPluginManageItemAction,
  showRetryToast as showActionRetryToast,
  showSuccessToast,
  pluginUnsupportedTooltip,
  usePluginInstallFlow,
} from '@moonshot-ai/app-client/composables';
import { toast } from '@moonshot-ai/app-client/client';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import ConfirmDialog from '../dialogs/ConfirmDialog.vue';
import EnableSwitch from './EnableSwitch.vue';
import ItemIcon from './ItemIcon.vue';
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
const { t } = useI18n();
const plugins = usePlugins();
const { state, rows, remove, setEnabled, refresh, busyKey } = plugins;
const { authorizePlugin } = useMcpAuthorization();
const membership = useCodeMembership();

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
const broken = computed(() => props.row.installedPlugin?.state === 'error');
const rowBusy = computed(() =>
  installBusy.value || removeBusy.value || toggleBusy.value || running.value,
);
const showInstall = computed(() =>
  !managed.value &&
  !broken.value &&
  (props.surface === 'detail' || !props.hasAction) &&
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
  broken.value ||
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

watch(installing, (isInstalling) => {
  if (isInstalling) close();
});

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
        ? t('plugins.updateAvailableToast', { version })
        : t('plugins.noUpdateAvailableToast'),
      duration: 3_000,
    });
  } finally {
    checkingUpdates.value = false;
  }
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
    const error = state.rowErrors[id];
    trackPluginManageItemAction({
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
      v-if="surface === 'marketplace' && (installing || creditProbePending)"
      class="plugin-actions__installing"
      role="status"
      :aria-label="t('settings.plugins.installing')"
    >
      <Spinner size="sm" />
    </span>
    <template v-else-if="row.installedPlugin && !installing">
      <span
        v-if="!managed"
        :class="surface === 'detail' ? undefined : 'ext-reveal'"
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
      <span
        :class="surface === 'marketplace'
          ? ['ext-reveal', { 'ext-reveal--gap-start': !managed || hasTrailingControls }]
          : 'plugin-actions__item plugin-actions__switch'"
      >
        <EnableSwitch
          :model-value="broken ? false : row.installedPlugin.enabled"
          :disabled="switchDisabled"
          :label="t('settings.plugins.enabled')"
          :tooltip="switchTooltip"
          @update:model-value="onToggle"
        />
      </span>
      <span
        v-if="surface === 'detail' && managed"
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
      <Tooltip
        v-if="showUnsupportedInstall && surface === 'detail'"
        :text="unsupportedTooltip ?? ''"
        placement="bottom"
        arrow
      >
        <span class="plugin-actions__disabled-install" tabindex="0">
          <Button size="xs" variant="primary" disabled tabindex="-1">
            {{ t('settings.plugins.install') }}
          </Button>
        </span>
      </Tooltip>
      <span v-else-if="showUnsupportedInstall" class="ext-reveal">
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
        :loading="installBusy || running || creditProbePending"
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
        disabled
      >
        {{ installLabel }}
      </Button>
      <span v-else-if="showInstall" class="ext-reveal">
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
    <template v-if="row.installedPlugin && !installing">
      <Transition name="ui-menu-pop">
        <Menu
          v-if="open"
          ref="menuRef"
          class="ui-menu-floating ext-menu plugin-actions__menu"
          :style="menuStyle"
          @click.stop
          @keydown="onMenuKeydown"
        >
          <MenuItem v-if="surface !== 'detail'" :disabled="rowBusy" @click="viewDetails">
            <Icon name="info" size="sm" />
            {{ t('plugins.viewDetails') }}
          </MenuItem>
          <MenuItem v-if="surface !== 'detail'" :disabled="rowBusy || checkingUpdates" @click="checkUpdates">
            <Icon name="refresh" size="sm" />
            {{ t('plugins.checkUpdates') }}
          </MenuItem>
          <MenuItem v-if="surface !== 'detail'" separator />
          <MenuItem danger :disabled="rowBusy || managed" @click="requestRemove">
            <Icon name="trash" size="sm" />
            {{ t('plugins.uninstallPlugin') }}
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
