<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppDeviceUpgradeStatus } from '@moonshot-ai/app-core/api';
import { deviceInstall, isRetryableDeviceFailure } from '@moonshot-ai/app-core/lib';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { track } from '@moonshot-ai/app-client/contracts';
import { devicesStore, type DeviceDisplayState, type MyDevice } from '@moonshot-ai/app-client/stores';
import { Button, Icon, IconButton, Input, Menu, MenuItem } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import { useDeviceFailureText } from '../composables/useDeviceFailureText';
import DeviceRow from './DeviceRow.vue';

const props = defineProps<{
  row: MyDevice;
  flash: boolean;
  createProject?: (deviceId: string) => void;
}>();

const emit = defineEmits<{
  error: [message: string];
}>();

const DOTS: Partial<Record<DeviceDisplayState, string>> = {
  ready: 'ok',
  connecting: 'running',
  failed: 'error',
  outdated: 'error',
  signedOut: 'error',
};
const DANGER_STATES: ReadonlySet<DeviceDisplayState> = new Set(['failed', 'outdated', 'signedOut']);

const { t } = useI18n();
const store = devicesStore();
const { confirm } = useConfirmDialog();
const failureText = useDeviceFailureText();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open: menuOpen, menuStyle, showAnchored, close: closeMenu } = useAnchoredMenu(menuRef);
const saving = ref(false);
const renaming = ref(false);
const renameValue = ref('');
const renameSubmitting = ref(false);
const renameFailed = ref(false);
const renameInput = ref<InstanceType<typeof Input> | null>(null);

const id = computed(() => props.row.id);
const added = computed(() => props.row.device !== undefined && props.row.device.enabled !== false);
const online = computed(() => props.row.registration?.status === 'online');
const name = computed(() => (props.row.device === undefined
  ? props.row.registration?.alias || id.value
  : store.displayName(id.value) ?? id.value));
const state = computed<DeviceDisplayState | undefined>(() => (props.row.device === undefined ? undefined : store.displayState(id.value)));
const upgrade = computed<AppDeviceUpgradeStatus | undefined>(() => {
  const status = props.row.device === undefined ? undefined : store.upgradeStatus(id.value);
  if (status !== 'failed') return status;
  return state.value === 'ready' || state.value === 'outdated' ? status : undefined;
});
const upgradeInline = computed(() => store.canUpgrade(id.value) && state.value === 'outdated');
const canReconnect = computed(() => upgrade.value === undefined && state.value === 'failed' && isRetryableDeviceFailure(props.row.device?.connectFailure));
const danger = computed(() => (upgrade.value === undefined
  ? state.value !== undefined && DANGER_STATES.has(state.value)
  : upgrade.value === 'failed'));

const stateLabel = computed(() => {
  if (upgrade.value !== undefined) return t(`workspace.deviceUpgrade.${upgrade.value}`);
  if (state.value !== undefined) return t(`workspace.deviceState.${state.value}`);
  return t(online.value ? 'remoteControl.online' : 'remoteControl.offline');
});

const dot = computed(() => {
  if (upgrade.value !== undefined) return upgrade.value === 'failed' ? 'error' : 'running';
  if (state.value !== undefined) return DOTS[state.value] ?? 'idle';
  return online.value ? 'ok' : 'idle';
});

const cli = computed(() => {
  const install = props.row.device?.install;
  if (install !== undefined) return install === 'cli';
  return deviceInstall(props.row.registration?.client_version ?? '')?.install === 'cli';
});

const details = computed<string[]>(() => {
  const device = props.row.device;
  if (upgrade.value === 'failed') {
    const reason = device?.upgradeError?.split('\n', 1)[0];
    return reason ? [reason] : [];
  }
  if (upgrade.value !== undefined) return [];
  if (state.value === 'failed') {
    const reason = failureText.label(device?.connectFailure, device?.remoteVersion) || device?.connectError?.split('\n', 1)[0];
    return reason ? [reason] : [];
  }
  if (state.value === 'outdated') {
    const hint = store.canUpgrade(id.value) ? '' : failureText.hint('outdated', { install: store.install(id.value), name: name.value });
    return hint ? [hint] : [];
  }
  if (state.value === 'duplicate' && device?.duplicateOf !== undefined) {
    return [t('settings.devices.duplicateOf', { name: store.displayName(device.duplicateOf) ?? device.duplicateOf })];
  }
  const offline = props.row.registration !== undefined && !online.value && state.value !== 'ready' && state.value !== 'connecting';
  return cli.value && offline ? [t('settings.devices.runCommand', { command: 'kimi rc' })] : [];
});

async function toggleMenu(event: MouseEvent): Promise<void> {
  if (menuOpen.value) {
    closeMenu();
    return;
  }
  await showAnchored(event, 'right');
}

async function setAdded(value: boolean): Promise<void> {
  closeMenu();
  if (saving.value || value === added.value) return;
  emit('error', '');
  saving.value = true;
  try {
    if (value) await store.addAccountDevice(id.value);
    else await store.remove(id.value);
  } catch {
    emit('error', t('settings.devices.saveFailed'));
  } finally {
    saving.value = false;
  }
}

function startProject(): void {
  closeMenu();
  props.createProject?.(id.value);
}

async function reconnect(): Promise<void> {
  closeMenu();
  await store.connect(id.value).catch(() => undefined);
}

function upgradeDevice(): void {
  closeMenu();
  void store.upgrade(id.value);
}

async function startRename(): Promise<void> {
  closeMenu();
  renaming.value = true;
  renameValue.value = name.value;
  renameFailed.value = false;
  await nextTick();
  renameInput.value?.focus();
  renameInput.value?.select();
}

function finishRename(): void {
  renaming.value = false;
  renameValue.value = '';
  renameFailed.value = false;
  emit('error', '');
}

function cancelRename(): void {
  track('remote_control_action', { action: 'rename', outcome: 'cancelled' });
  finishRename();
}

function failRename(): void {
  renameFailed.value = true;
  emit('error', t('remoteControl.renameFailed'));
}

async function submitRename(): Promise<void> {
  const alias = renameValue.value.trim();
  if (renameSubmitting.value) return;
  if (alias.length === 0 || alias.length > 50) {
    failRename();
    return;
  }
  renameSubmitting.value = true;
  renameFailed.value = false;
  try {
    await store.renameRegistration(id.value, alias);
    track('remote_control_action', { action: 'rename', outcome: 'ok' });
    finishRename();
  } catch {
    track('remote_control_action', { action: 'rename', outcome: 'error' });
    failRename();
  } finally {
    renameSubmitting.value = false;
  }
}

async function removeFromAccount(): Promise<void> {
  closeMenu();
  emit('error', '');
  const action = online.value ? 'deactivate' : 'delete';
  try {
    const confirmed = await confirm({
      title: t(action === 'delete' ? 'remoteControl.deleteTitle' : 'remoteControl.deactivateTitle', { name: name.value }),
      message: t(action === 'delete' ? 'remoteControl.deleteHint' : 'remoteControl.deactivateHint', { name: name.value }),
      confirmLabel: t(action === 'delete' ? 'remoteControl.delete' : 'remoteControl.deactivate'),
      cancelLabel: t('remoteControl.cancel'),
      variant: 'danger',
      initialFocus: 'cancel',
      action: () => (action === 'delete' ? store.deleteRegistration(id.value) : store.deactivateRegistration(id.value)),
    });
    track('remote_control_action', { action, outcome: confirmed ? 'ok' : 'cancelled', target: 'other_device' });
  } catch (error) {
    track('remote_control_action', { action, outcome: 'error', target: 'other_device' });
    const message = error instanceof Error ? error.message.trim() : '';
    emit('error', message || t('remoteControl.actionFailed'));
  }
}
</script>

<template>
  <DeviceRow
    :device-id="row.id"
    :name="name"
    icon="device-desktop"
    :dot="dot"
    :state="stateLabel"
    :via="t('settings.devices.viaAccount')"
    :danger="danger"
    :dimmed="!online && state !== 'ready'"
    :flash="flash"
    :menu-open="menuOpen"
    @menu="toggleMenu"
  >
    <template v-if="renaming" #editor>
      <form class="acc-rename" @submit.prevent="void submitRename()">
        <Input
          ref="renameInput"
          v-model="renameValue"
          size="sm"
          maxlength="50"
          :error="renameFailed"
          :disabled="renameSubmitting"
          :placeholder="t('remoteControl.renamePlaceholder')"
          :aria-label="t('remoteControl.rename')"
          @keydown.esc.prevent="cancelRename"
        />
        <IconButton size="sm" type="submit" :label="t('remoteControl.save')" :tooltip="t('remoteControl.save')" :disabled="renameSubmitting || renameValue.trim().length === 0">
          <Icon name="check" />
        </IconButton>
        <IconButton size="sm" :label="t('remoteControl.cancel')" :tooltip="t('remoteControl.cancel')" :disabled="renameSubmitting" @click="cancelRename">
          <Icon name="close" />
        </IconButton>
      </form>
    </template>
    <template #status>
      <span v-for="(detail, index) in details" :key="index" class="dr-detail" :title="detail">{{ detail }}</span>
    </template>
    <template #action>
      <Button v-if="upgradeInline" class="dr-action dr-upgrade" variant="secondary" size="xs" @click="upgradeDevice">{{ t('settings.devices.upgradeShort') }}</Button>
      <Button v-else-if="canReconnect" class="dr-action dr-reconnect" variant="secondary" size="xs" @click="reconnect">{{ t('settings.devices.reconnect') }}</Button>
      <Button v-else-if="!added" class="dr-action dr-connect" variant="secondary" size="xs" :loading="saving" @click="setAdded(true)">{{ t('settings.devices.connect') }}</Button>
    </template>

    <Transition name="ui-menu-pop">
      <Menu v-if="menuOpen" ref="menuRef" class="ui-menu-floating dr-menu" :style="menuStyle" @click.stop>
        <template v-if="added">
          <MenuItem v-if="createProject && state === 'ready'" class="dr-menu-project" @click="startProject">
            <Icon name="folder-plus" size="sm" />{{ t('workspace.dialog.createTitle') }}
          </MenuItem>
          <MenuItem class="dr-menu-reconnect" @click="reconnect">
            <Icon name="refresh" size="sm" />{{ t('settings.devices.reconnect') }}
          </MenuItem>
          <MenuItem v-if="store.canUpgrade(row.id) && !upgradeInline" class="dr-menu-upgrade" @click="upgradeDevice">
            <Icon name="download" size="sm" />{{ t('settings.devices.upgrade') }}
          </MenuItem>
          <MenuItem separator />
        </template>
        <MenuItem v-if="row.registration" class="dr-menu-rename" @click="startRename">
          <Icon name="pencil" size="sm" />{{ t('remoteControl.rename') }}
        </MenuItem>
        <MenuItem v-if="added" class="dr-menu-disconnect" @click="setAdded(false)">
          <Icon name="link-off" size="sm" />{{ t('settings.devices.disconnect') }}
        </MenuItem>
        <MenuItem v-if="row.registration" class="dr-menu-delete" danger @click="removeFromAccount">
          <Icon :name="online ? 'close' : 'trash'" size="sm" />{{ t(online ? 'remoteControl.deactivate' : 'remoteControl.delete') }}
        </MenuItem>
      </Menu>
    </Transition>
  </DeviceRow>
</template>

<style scoped>
.dr-action { flex: none; }
.acc-rename { display: flex; flex: 1; align-items: center; gap: var(--space-2); min-width: 0; }
</style>
