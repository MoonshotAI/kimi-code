<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { RcDevice } from '../../core/lib';
import {
  buildOfficialRcDeviceUrl,
  copyTextToClipboard,
  deviceSwitchUrl,
  isRcLocation,
  readDeviceIdFromLocation,
} from '../../core/lib';
import { useConfirmDialog } from '../../client/composables';
import { Button, Icon, Input, isImeKeyEvent, Spinner } from '../../ui';
import { remoteControlErrorText, type RemoteControlController } from '../../composables/useRemoteControl';
import { createRemoteControlQrDataUrl } from '../../lib/remoteControlQr';
import { formatDevicePlatform } from './devicePlatform';

const props = defineProps<{
  controller: RemoteControlController;
  deviceId: string;
}>();

const emit = defineEmits<{
  closed: [];
}>();

const { t } = useI18n();
const { confirm } = useConfirmDialog();

const status = computed(() => props.controller.status.value);
const rcMode = isRcLocation(window.location);
const urlDeviceId = readDeviceIdFromLocation(window.location);

void props.controller.loadRelayOrigin();

const device = computed<RcDevice | undefined>(() =>
  (props.controller.devices.value ?? []).find((d) => d.device_id === props.deviceId),
);

function isCurrent(d: RcDevice): boolean {
  return d.device_id === status.value?.device_id || (rcMode && d.device_id === urlDeviceId);
}

const shareUrl = computed(() => {
  const d = device.value;
  if (!d) return '';
  if (status.value?.url && status.value.device_id === d.device_id) {
    return status.value.url;
  }
  return buildOfficialRcDeviceUrl(d.device_id, props.controller.relayOrigin.value);
});

const qrDataUrl = ref<string | undefined>(undefined);
let qrGeneration = 0;

watch(
  shareUrl,
  async (url) => {
    const gen = ++qrGeneration;
    qrDataUrl.value = undefined;
    if (!url) return;
    const next = await createRemoteControlQrDataUrl(url);
    if (gen === qrGeneration) qrDataUrl.value = next;
  },
  { immediate: true },
);

const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

async function onCopyLink(): Promise<void> {
  const ok = await copyTextToClipboard(shareUrl.value);
  if (!ok) return;
  copied.value = true;
  if (copiedTimer !== undefined) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied.value = false;
    copiedTimer = undefined;
  }, 2000);
}

const renaming = ref(false);
const renameValue = ref('');
const renameBusy = ref(false);
const renameFailed = ref(false);

function startRename(): void {
  if (!device.value) return;
  renaming.value = true;
  renameValue.value = device.value.alias;
  renameFailed.value = false;
}

async function submitRename(): Promise<void> {
  const alias = renameValue.value.trim();
  if (!device.value || renameBusy.value) return;
  if (alias.length === 0 || alias.length > 50) {
    renameFailed.value = true;
    return;
  }
  renameBusy.value = true;
  renameFailed.value = false;
  try {
    await props.controller.renameDevice(device.value.device_id, alias);
    renaming.value = false;
  } catch {
    renameFailed.value = true;
  } finally {
    renameBusy.value = false;
  }
}
function onRenameEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  void submitRename();
}

const dangerBusy = ref(false);
const actionError = ref('');

async function requestDangerAction(): Promise<void> {
  const d = device.value;
  if (!d || dangerBusy.value || isCurrent(d)) return;
  actionError.value = '';
  const offline = d.status === 'offline';
  try {
    const confirmed = await confirm({
      title: offline ? t('remoteControl.deleteTitle', { name: d.alias }) : t('remoteControl.deactivateTitle', { name: d.alias }),
      message: offline ? t('remoteControl.deleteHint', { name: d.alias }) : t('remoteControl.deactivateHint', { name: d.alias }),
      confirmLabel: offline ? t('remoteControl.delete') : t('remoteControl.deactivate'),
      cancelLabel: t('remoteControl.cancel'),
      variant: 'danger',
      initialFocus: 'cancel',
      action: async () => {
        dangerBusy.value = true;
        try {
          if (offline) await props.controller.deleteDevice(d.device_id);
          else await props.controller.deactivateDevice(d.device_id);
        } finally {
          dangerBusy.value = false;
        }
      },
    });
    if (confirmed) emit('closed');
  } catch (error) {
    dangerBusy.value = false;
    actionError.value = remoteControlErrorText(error, t('remoteControl.actionFailed'));
  }
}

async function switchHere(): Promise<void> {
  const d = device.value;
  if (!d || d.status !== 'online') return;
  const relayOrigin = await props.controller.loadRelayOrigin();
  window.location.assign(deviceSwitchUrl(d.device_id, window.location, relayOrigin));
}

function formatTime(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}
</script>

<template>
  <div class="mdd">
    <div v-if="!device" class="mdd-missing">
      <Spinner size="sm" />
      <span>{{ t('common.loading') }}</span>
    </div>
    <template v-else>
      <div class="mdd-scroll">
        <div class="mdd-hero">
          <div class="mdd-hero-icon"><Icon name="device-desktop" size="lg" /></div>
          <div class="mdd-hero-name">{{ device.alias }}</div>
          <div class="mdd-hero-status">
            <span class="mdd-dot" :class="{ off: device.status !== 'online' }" />
            <span>{{ device.status === 'online' ? t('remoteControl.online') : t('remoteControl.offline') }}</span>
          </div>
        </div>

        <section class="mdd-sec">
          <div class="mdd-card mdd-info">
            <div class="mdd-kv"><span class="mdd-k">{{ t('mobile.systemPlatformLabel') }}</span><span class="mdd-v">{{ formatDevicePlatform(device.platform) }}</span></div>
            <div class="mdd-kv"><span class="mdd-k">{{ t('mobile.clientVersionLabel') }}</span><span class="mdd-v">{{ device.client_version || '—' }}</span></div>
            <div class="mdd-kv"><span class="mdd-k">{{ t('mobile.lastConnectedLabel') }}</span><span class="mdd-v">{{ formatTime(device.last_remote_access_at || device.updated_at) }}</span></div>
          </div>
        </section>

        <section class="mdd-sec">
          <div class="mdd-label">{{ t('mobile.remoteAccessGroup') }}</div>
          <div class="mdd-card mdd-share">
            <div class="mdd-qr-box">
              <img v-if="qrDataUrl" class="mdd-qr-img" :src="qrDataUrl" :alt="t('remoteControl.qrAlt')" />
            </div>
            <div class="mdd-share-info">
              <div class="mdd-share-title">{{ t('mobile.scanQrTitle') }}</div>
              <div class="mdd-share-sub">{{ t('mobile.scanQrHint') }}</div>
              <Button variant="secondary" size="md" class="mdd-copy-btn" @click="onCopyLink">
                <Icon :name="copied ? 'check' : 'copy'" size="sm" />
                <span>{{ copied ? t('remoteControl.copied') : t('remoteControl.copyLink') }}</span>
              </Button>
            </div>
          </div>
        </section>

        <section class="mdd-sec">
          <div class="mdd-label">{{ t('mobile.deviceManageGroup') }}</div>
          <div class="mdd-card mdd-manage">
            <template v-if="!renaming">
              <button type="button" class="mdd-action-row" @click="startRename">
                <Icon name="pencil" size="sm" class="mdd-row-ic" />
                <span class="mdd-row-text">{{ t('devices.renameTitle') }}</span>
                <Icon name="chevron-right" size="sm" class="mdd-row-chev" />
              </button>
            </template>
            <div v-else class="mdd-rename-box">
              <Input
                v-model="renameValue"
                size="sm"
                :placeholder="t('remoteControl.renamePlaceholder')"
                :error="renameFailed"
                :disabled="renameBusy"
                @keydown.enter="onRenameEnter"
              />
              <div v-if="renameFailed" class="mdd-rename-err">{{ t('devices.renameFailed') }}</div>
              <div class="mdd-rename-actions">
                <Button variant="secondary" size="md" class="mdd-rename-btn" :disabled="renameBusy" @click="renaming = false">
                  {{ t('remoteControl.cancel') }}
                </Button>
                <Button variant="primary" size="md" class="mdd-rename-btn" :loading="renameBusy" @click="void submitRename()">
                  {{ t('remoteControl.save') }}
                </Button>
              </div>
            </div>
            <div v-if="!isCurrent(device)" class="mdd-sep" />
            <button
              v-if="!isCurrent(device)"
              type="button"
              class="mdd-action-row danger"
              :disabled="dangerBusy"
              @click="void requestDangerAction()"
            >
              <Icon name="close" size="sm" class="mdd-row-ic" />
              <span class="mdd-row-text">{{ device.status === 'online' ? t('remoteControl.deactivate') : t('remoteControl.delete') }}</span>
            </button>
          </div>
          <div v-if="actionError" class="mdd-error" role="alert">{{ actionError }}</div>
        </section>
      </div>

      <div v-if="!isCurrent(device) && device.status === 'online'" class="mdd-footer">
        <Button variant="primary" size="lg" class="mdd-switch-btn" @click="void switchHere()">
          {{ t('mobile.switchToThisDevice') }}
        </Button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.mdd {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  height: 100%;
  background: var(--color-bg);
}
.mdd-missing {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}
.mdd-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: var(--space-2) var(--space-4) var(--space-6);
}
.mdd-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: var(--space-4) 0 var(--space-4);
}
.mdd-hero-icon {
  width: 64px;
  height: 64px;
  border-radius: var(--radius-xl);
  background: var(--color-surface-sunken);
  color: var(--color-accent);
  display: flex;
  align-items: center;
  justify-content: center;
}
.mdd-hero-name {
  margin-top: var(--space-3);
  font-size: var(--text-xl, 20px);
  font-weight: var(--weight-semibold);
  color: var(--color-text);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mdd-hero-status {
  margin-top: var(--space-1);
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.mdd-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--radius-full);
  background: var(--color-success);
}
.mdd-dot.off {
  background: var(--color-text-faint);
}
.mdd-sec {
  margin-top: var(--space-4);
}
.mdd-label {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  padding: 0 var(--space-1) var(--space-2);
}
.mdd-card {
  background: var(--color-surface-sunken);
  border-radius: var(--radius-xl);
  overflow: hidden;
}
.mdd-kv {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 48px;
  padding: var(--space-3);
}
.mdd-kv + .mdd-kv {
  border-top: var(--p-hairline) solid var(--color-line);
}
.mdd-k {
  font-size: var(--text-sm);
  color: var(--color-text-muted);
  flex: none;
}
.mdd-v {
  font-size: var(--text-sm);
  color: var(--color-text);
  text-align: right;
  overflow-wrap: anywhere;
}
.mdd-share {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3);
}
.mdd-qr-box {
  flex: none;
  width: 104px;
  height: 104px;
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  border: var(--p-hairline) solid var(--color-line);
  display: flex;
  align-items: center;
  justify-content: center;
}
.mdd-qr-img {
  width: 92px;
  height: 92px;
  display: block;
}
.mdd-share-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
}
.mdd-share-title {
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.mdd-share-sub {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  line-height: 1.4;
}
.mdd-share-info .mdd-copy-btn {
  margin-top: var(--space-2);
  height: 36px;
  min-height: 36px;
  padding: 0 var(--space-3);
  font-size: var(--text-sm);
  border-radius: var(--radius-md);
}
.mdd-action-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 50px;
  padding: 0 var(--space-3);
  border: none;
  background: transparent;
  font-family: var(--font-ui);
  color: var(--color-text);
  font-size: var(--text-base);
  cursor: pointer;
  text-align: left;
}
.mdd-action-row:active {
  background: var(--color-hover);
}
.mdd-action-row.danger {
  color: var(--color-danger);
}
.mdd-row-ic {
  flex: none;
  color: inherit;
}
.mdd-row-text {
  flex: 1;
}
.mdd-row-chev {
  color: var(--color-text-faint);
}
.mdd-sep {
  height: var(--p-hairline);
  background: var(--color-line);
  margin-left: var(--space-3);
}
.mdd-rename-box {
  padding: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.mdd-rename-err {
  font-size: var(--text-xs);
  color: var(--color-danger);
}
.mdd-rename-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}
.mdd-error {
  margin-top: var(--space-2);
  font-size: var(--text-xs);
  color: var(--color-danger);
}
.mdd-footer {
  flex: none;
  padding: var(--space-3) var(--space-4) calc(var(--space-3) + var(--safe-bottom, 0px));
  background: var(--color-bg);
  border-top: var(--p-hairline) solid var(--color-line);
}
.mdd-rename-actions .mdd-rename-btn {
  flex: 1;
  height: 36px;
  min-height: 36px;
  min-width: 0;
  font-size: var(--text-sm);
}
.mdd-footer .mdd-switch-btn {
  width: 100%;
  height: 48px;
  font-size: var(--text-base);
}
</style>
