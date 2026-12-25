<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import type { RcDevice } from '../../core/lib';
import { useAnchoredMenu } from '../../features';
import { BlockState, InlineNotice, SettingsRow, SettingsSection, StatusLabel } from '../../features/settings/ui';
import { Badge, Icon, IconButton, Input, Link, Menu, MenuItem, Spinner } from '../../ui';

import { track } from '../../lib/track';

const props = defineProps<{
  devices: RcDevice[] | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  currentDeviceId?: string;
  refresh: () => Promise<void>;
  rename: (deviceId: string, alias: string) => Promise<void>;
}>();

const emit = defineEmits<{
  confirm: [device: RcDevice];
}>();

const { t } = useI18n();

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const menuDevice = ref<RcDevice | null>(null);
const {
  open: menuOpen,
  menuStyle,
  showAnchored,
  close: closeAnchoredMenu,
} = useAnchoredMenu(menuRef);

watch(menuOpen, (open) => {
  if (!open) menuDevice.value = null;
});

async function toggleMenu(device: RcDevice, event: MouseEvent): Promise<void> {
  if (menuOpen.value && menuDevice.value?.device_id === device.device_id) {
    closeAnchoredMenu();
    return;
  }
  menuDevice.value = device;
  await showAnchored(event, 'right');
}

function closeMenu(): void {
  closeAnchoredMenu();
  menuDevice.value = null;
}

function onRefresh(): void {
  track('remote_control_action', { action: 'refresh_devices' });
  void props.refresh();
}

const renamingId = ref<string | null>(null);
const renameValue = ref('');
const renameSubmitting = ref(false);
const renameFailed = ref(false);
const renameInput = ref<InstanceType<typeof Input> | null>(null);

async function startRename(device: RcDevice): Promise<void> {
  closeMenu();
  renamingId.value = device.device_id;
  renameValue.value = device.alias;
  renameFailed.value = false;
  await nextTick();
  renameInput.value?.focus();
  renameInput.value?.select();
}

function resetRename(): void {
  renamingId.value = null;
  renameValue.value = '';
  renameFailed.value = false;
}

function cancelRename(): void {
  track('remote_control_action', { action: 'rename', outcome: 'cancelled' });
  resetRename();
}

async function submitRename(device: RcDevice): Promise<void> {
  const alias = renameValue.value.trim();
  if (renameSubmitting.value) return;
  if (alias.length === 0 || alias.length > 50) {
    renameFailed.value = true;
    return;
  }
  renameSubmitting.value = true;
  renameFailed.value = false;
  try {
    await props.rename(device.device_id, alias);
    track('remote_control_action', { action: 'rename', outcome: 'ok' });
    resetRename();
  } catch {
    track('remote_control_action', { action: 'rename', outcome: 'error' });
    renameFailed.value = true;
  } finally {
    renameSubmitting.value = false;
  }
}

function requestConfirm(device: RcDevice): void {
  closeMenu();
  emit('confirm', device);
}

function deviceMeta(device: RcDevice): string {
  return [device.platform, device.client_version].filter((part) => part.trim().length > 0).join('｜');
}
</script>

<template>
  <SettingsSection :title="t('remoteControl.devicesTitle')">
    <template #action>
      <IconButton
        size="sm"
        :label="t('remoteControl.refreshDevices')"
        :tooltip="t('remoteControl.refresh')"
        :disabled="refreshing"
        @click="onRefresh"
      >
        <Spinner v-if="refreshing" size="xs" />
        <Icon v-else name="refresh" />
      </IconButton>
    </template>

    <BlockState v-if="devices === null && loading" state="loading" />

    <BlockState
      v-else-if="devices === null && error"
      state="error"
      :title="t('remoteControl.devicesLoadFailed')"
      :hint="error"
      :retry-label="t('remoteControl.retry')"
      @retry="onRefresh"
    />

    <BlockState
      v-else-if="devices !== null && devices.length === 0"
      state="empty"
      :title="t('remoteControl.emptyDevicesTitle')"
      :hint="t('remoteControl.emptyDevicesHint')"
    >
      <template #icon>
        <Icon name="device-desktop" />
      </template>
    </BlockState>

    <template v-else-if="devices !== null">
      <InlineNotice v-if="error" tone="error">
        {{ t('remoteControl.devicesLoadFailed') }}
        <template #action>
          <Link variant="muted" @click="onRefresh">{{ t('remoteControl.retry') }}</Link>
        </template>
      </InlineNotice>
      <SettingsRow
        v-for="device in devices"
        :key="device.device_id"
        class="rc-device"
        :class="{ 'rc-device--offline': device.status !== 'online' }"
        variant="two-line"
      >
        <template #lead>
          <span class="rc-device__icon">
            <Icon name="device-desktop" />
          </span>
        </template>

        <form
          v-if="renamingId === device.device_id"
          class="rc-device__rename"
          @submit.prevent="void submitRename(device)"
        >
          <Input
            :ref="
              (el) => {
                renameInput = el as InstanceType<typeof Input> | null;
              }
            "
            v-model="renameValue"
            size="sm"
            maxlength="50"
            :error="renameFailed"
            :disabled="renameSubmitting"
            :placeholder="t('remoteControl.renamePlaceholder')"
            :aria-label="t('remoteControl.rename')"
            @keydown.esc.prevent="cancelRename"
          />
          <IconButton
            size="sm"
            type="submit"
            :label="t('remoteControl.save')"
            :tooltip="t('remoteControl.save')"
            :disabled="renameSubmitting || renameValue.trim().length === 0"
          >
            <Icon name="check" />
          </IconButton>
          <IconButton
            size="sm"
            :label="t('remoteControl.cancel')"
            :tooltip="t('remoteControl.cancel')"
            :disabled="renameSubmitting"
            @click="cancelRename"
          >
            <Icon name="close" />
          </IconButton>
        </form>

        <template v-else>
          <div class="rc-device__name-line">
            <span class="rc-device__name" :title="device.alias">{{ device.alias }}</span>
            <Badge v-if="device.device_id === currentDeviceId" variant="neutral" size="sm">
              {{ t('remoteControl.currentDevice') }}
            </Badge>
            <StatusLabel
              class="rc-device__status"
              :type="device.status === 'online' ? 'success' : 'muted'"
              :label="device.status === 'online' ? t('remoteControl.online') : t('remoteControl.offline')"
            />
          </div>
          <div class="rc-device__meta" :title="deviceMeta(device)">{{ deviceMeta(device) }}</div>
        </template>

        <template v-if="renamingId !== device.device_id" #trail>
          <IconButton
            class="rc-device__menu-button"
            size="sm"
            :label="t('remoteControl.deviceMenu')"
            :tooltip="t('remoteControl.deviceMenu')"
            @click="void toggleMenu(device, $event)"
          >
            <Icon name="dots-horizontal" />
          </IconButton>
        </template>
      </SettingsRow>
      <InlineNotice v-if="renameFailed" tone="error" class="rc-devices__notice">
        {{ t('remoteControl.renameFailed') }}
      </InlineNotice>
    </template>
  </SettingsSection>

  <Teleport to="body">
    <Transition name="ui-menu-pop">
      <Menu
        v-if="menuDevice"
        ref="menuRef"
        class="rc-device__menu"
        role="menu"
        :style="menuStyle"
        @click.stop
      >
        <MenuItem role="menuitem" @click="void startRename(menuDevice)">
          <Icon name="pencil" size="sm" />
          <span>{{ t('remoteControl.rename') }}</span>
        </MenuItem>
        <MenuItem
          v-if="menuDevice.status === 'online'"
          role="menuitem"
          danger
          @click="requestConfirm(menuDevice)"
        >
          <Icon name="close" size="sm" />
          <span>{{ t('remoteControl.deactivate') }}</span>
        </MenuItem>
        <MenuItem
          v-if="menuDevice.status === 'offline'"
          role="menuitem"
          danger
          @click="requestConfirm(menuDevice)"
        >
          <Icon name="trash" size="sm" />
          <span>{{ t('remoteControl.delete') }}</span>
        </MenuItem>
      </Menu>
    </Transition>
  </Teleport>
</template>

<style scoped>
.rc-devices__notice {
  min-height: 42px;
  padding: var(--space-2) 0;
}
.rc-device__icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--color-text-muted);
}
.rc-device__icon :deep(svg) {
  width: 18px;
  height: 18px;
}
.rc-device__name-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  line-height: 20px;
}
.rc-device__name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rc-device__meta {
  margin-top: var(--space-05);
  overflow: hidden;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rc-device--offline .rc-device__name {
  color: var(--color-text-faint);
}
.rc-device__rename {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  max-width: 100%;
  min-width: 0;
}
.rc-device__menu {
  position: fixed;
  z-index: calc(var(--z-modal) + 1);
  min-width: 148px;
  overflow-y: auto;
  user-select: none;
}
@media (max-width: 720px) {
  .rc-device__status :deep(.status-label__text) {
    display: none;
  }
  .rc-device__meta {
    max-width: 220px;
  }
}
</style>
