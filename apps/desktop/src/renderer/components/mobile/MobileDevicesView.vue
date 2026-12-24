<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { RcDevice } from '../../core/lib';
import {
  deviceSwitchUrl,
  isRcLocation,
  readDeviceIdFromLocation,
  readReturnOrigin,
} from '../../core/lib';
import { BottomSheet } from '../../features';
import { Button, Icon, Spinner } from '../../ui';
import type { RemoteControlController } from '../../composables/useRemoteControl';
import { formatDevicePlatform } from './devicePlatform';

const props = defineProps<{
  controller: RemoteControlController;
}>();

const emit = defineEmits<{
  openDevice: [deviceId: string];
}>();

const { t } = useI18n();

const status = computed(() => props.controller.status.value);
const devices = computed(() => props.controller.devices.value ?? []);
const rcMode = isRcLocation(window.location);
const urlDeviceId = readDeviceIdFromLocation(window.location);
const returnOrigin = readReturnOrigin(window.location);
const returnOriginHost = returnOrigin === undefined ? '' : new URL(returnOrigin).host;

function isCurrent(deviceId: string): boolean {
  return deviceId === status.value?.device_id || (rcMode && deviceId === urlDeviceId);
}

const currentDevice = computed<RcDevice | undefined>(
  () => devices.value.find((d) => isCurrent(d.device_id)) ?? undefined,
);
const currentLabel = computed(
  () =>
    currentDevice.value?.alias ||
    status.value?.device_name ||
    (rcMode ? t('mobile.tabDevices') : t('mobile.localDevice')),
);
const currentOnline = computed(
  () => currentDevice.value?.status !== 'offline',
);

const orderedDevices = computed<RcDevice[]>(() =>
  devices.value.toSorted((a, b) => {
    const ca = isCurrent(a.device_id) ? 1 : 0;
    const cb = isCurrent(b.device_id) ? 1 : 0;
    if (ca !== cb) return cb - ca;
    if (a.status !== b.status) return a.status === 'online' ? -1 : 1;
    return a.alias.localeCompare(b.alias);
  }),
);

const switchSheetOpen = ref(false);

async function switchToDevice(device: RcDevice): Promise<void> {
  if (device.status !== 'online' || isCurrent(device.device_id)) return;
  switchSheetOpen.value = false;
  const relayOrigin = await props.controller.loadRelayOrigin();
  window.location.assign(deviceSwitchUrl(device.device_id, window.location, relayOrigin));
}

function returnToLocal(): void {
  if (returnOrigin === undefined) return;
  window.location.assign(returnOrigin);
}
</script>

<template>
  <div class="mdv">
    <div class="mdv-scroll">
      <section class="mdv-sec">
        <div class="mdv-label">{{ t('mobile.currentDeviceGroup') }}</div>
        <div class="mdv-card mdv-current">
          <div class="mdv-cur-top">
            <div class="mdv-cur-icon"><Icon name="device-desktop" size="lg" /></div>
            <div class="mdv-cur-info">
              <div class="mdv-cur-name">{{ currentLabel }}</div>
              <div class="mdv-cur-sub">
                <span class="mdv-dot" :class="{ off: rcMode && !currentOnline }" />
                <template v-if="rcMode">
                  <span>{{ currentOnline ? t('remoteControl.online') : t('remoteControl.offline') }}</span>
                  <span>· {{ t('mobile.viewingCurrentDevice') }}</span>
                </template>
                <span v-else>{{ t('mobile.localDirectConnection') }}</span>
              </div>
            </div>
          </div>
          <div class="mdv-cur-actions">
            <Button
              v-if="currentDevice"
              variant="secondary"
              size="md"
              class="mdv-act-btn"
              @click="currentDevice && emit('openDevice', currentDevice.device_id)"
            >
              {{ t('mobile.viewQrLink') }}
            </Button>
            <Button variant="secondary" size="md" class="mdv-act-btn" @click="switchSheetOpen = true">
              {{ t('mobile.switchDevice') }}
            </Button>
          </div>
          <Button
            v-if="returnOrigin"
            variant="secondary"
            size="md"
            class="mdv-act-btn mdv-return-btn"
            @click="returnToLocal"
          >
            {{ t('mobile.returnToLocalDevice', { host: returnOriginHost }) }}
          </Button>
        </div>
      </section>

      <section class="mdv-sec">
        <div class="mdv-label mdv-label-row">
          <span>{{ t('mobile.myDevicesGroup') }}</span>
          <span v-if="devices.length > 0" class="mdv-count">{{ t('mobile.deviceCountLabel', { n: devices.length }, devices.length) }}</span>
        </div>
        <div class="mdv-card mdv-list">
          <div v-if="props.controller.devicesLoading.value" class="mdv-state">
            <Spinner size="sm" />
          </div>
          <div v-else-if="props.controller.devicesError.value" class="mdv-state">
            <span class="mdv-err-text">{{ t('remoteControl.devicesLoadFailed') }}</span>
            <Button variant="secondary" size="md" @click="void props.controller.refreshDevices()">
              {{ t('remoteControl.retry') }}
            </Button>
          </div>
          <div v-else-if="orderedDevices.length === 0" class="mdv-state">
            <span class="mdv-empty-text">{{ t('devices.emptyTitle') }}</span>
            <span class="mdv-empty-hint">{{ t('devices.emptyHint') }}</span>
          </div>
          <template v-else>
            <template v-for="(d, idx) in orderedDevices" :key="d.device_id">
              <div v-if="idx > 0" class="mdv-sep" />
              <button
                type="button"
                class="mdv-row"
                @click="emit('openDevice', d.device_id)"
              >
                <span class="mdv-row-icon" :class="{ dim: d.status !== 'online' }">
                  <Icon name="device-desktop" size="md" />
                </span>
                <span class="mdv-row-main">
                  <span class="mdv-row-title m-ellipsis" :class="{ dim: d.status !== 'online' }">{{ d.alias }}</span>
                  <span class="mdv-row-sub">{{ formatDevicePlatform(d.platform) }} · {{ d.status === 'online' ? t('remoteControl.online') : t('remoteControl.offline') }}</span>
                </span>
                <span v-if="isCurrent(d.device_id)" class="mdv-cur-tag">{{ t('mobile.currentDeviceTag') }}</span>
                <Icon class="mdv-row-chev" name="chevron-right" size="sm" aria-hidden="true" />
              </button>
            </template>
          </template>
        </div>
      </section>
    </div>

    <Teleport to="body">
      <BottomSheet
        :model-value="switchSheetOpen"
        :title="t('mobile.switchDevice')"
        @update:model-value="switchSheetOpen = $event"
      >
        <div class="mdv-switch-list">
          <button
            v-if="returnOrigin"
            type="button"
            class="mdv-switch-row"
            @click="returnToLocal"
          >
            <Icon name="device-desktop" size="md" />
            <span class="mdv-switch-name">{{ t('mobile.returnToLocal') }}</span>
            <span class="mdv-switch-meta">{{ returnOriginHost }}</span>
          </button>
          <div v-if="!rcMode" class="mdv-switch-hint">{{ t('mobile.switchRemoteHint') }}</div>
          <button
            v-for="d in orderedDevices"
            :key="d.device_id"
            type="button"
            class="mdv-switch-row"
            :disabled="d.status !== 'online' || isCurrent(d.device_id)"
            @click="void switchToDevice(d)"
          >
            <Icon name="device-desktop" size="md" />
            <span class="mdv-switch-name">{{ d.alias }}</span>
            <span class="mdv-switch-meta">
              {{ isCurrent(d.device_id) ? t('mobile.currentDeviceTag') : d.status === 'online' ? t('remoteControl.online') : t('remoteControl.offline') }}
            </span>
            <Icon v-if="isCurrent(d.device_id)" name="check" size="sm" style="color: var(--color-accent)" />
          </button>
        </div>
      </BottomSheet>
    </Teleport>
  </div>
</template>

<style scoped src="./mobile-shared.css"></style>

<style scoped>
.mdv {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  width: 100%;
  background: var(--color-bg);
}
.mdv-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: var(--space-1) var(--space-4) var(--space-5);
}
.mdv-sec {
  margin-top: var(--space-3);
}
.mdv-label {
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  color: var(--color-text-muted);
  padding: 0 var(--space-1) var(--space-2);
}
.mdv-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.mdv-count {
  color: var(--color-text-faint);
  font-weight: var(--weight-regular);
}
.mdv-card {
  background: var(--color-surface-sunken);
  border-radius: var(--radius-xl);
  overflow: hidden;
}
.mdv-current {
  padding: var(--space-3);
}
.mdv-cur-top {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.mdv-cur-icon {
  flex: none;
  width: 46px;
  height: 46px;
  border-radius: var(--radius-lg);
  background: var(--color-bg);
  color: var(--color-accent);
  display: flex;
  align-items: center;
  justify-content: center;
}
.mdv-cur-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mdv-cur-name {
  font-size: var(--text-base);
  font-weight: var(--weight-semibold);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mdv-cur-sub {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.mdv-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--radius-full);
  background: var(--color-success);
  flex: none;
}
.mdv-dot.off {
  background: var(--color-text-faint);
}
.mdv-cur-actions {
  display: flex;
  gap: var(--space-2);
  margin-top: var(--space-3);
}
.mdv .mdv-act-btn {
  flex: 1 1 0;
  min-width: 0;
  height: 40px;
  min-height: 40px;
  padding: 0 var(--space-2);
  font-size: var(--text-sm);
  line-height: 20px;
  border-radius: var(--radius-lg);
}
.mdv .mdv-return-btn {
  width: 100%;
  margin-top: var(--space-2);
}
.mdv-switch-hint {
  padding: 0 var(--space-3) var(--space-2);
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  line-height: 1.5;
}
.mdv-list {
  display: flex;
  flex-direction: column;
}
.mdv-sep {
  height: var(--p-hairline);
  background: var(--color-line);
  margin-left: 60px;
}
.mdv-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 64px;
  padding: var(--space-2) var(--space-3);
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
  font-family: var(--font-ui);
}
.mdv-row:active {
  background: var(--color-hover);
}
.mdv-row-icon {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-md);
  background: var(--color-bg);
  color: var(--color-accent);
  display: flex;
  align-items: center;
  justify-content: center;
}
.mdv-row-icon.dim {
  color: var(--color-text-faint);
}
.mdv-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.mdv-row-title {
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.mdv-row-title.dim {
  color: var(--color-text-muted);
}
.mdv-row-sub {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.mdv-cur-tag {
  flex: none;
  font-size: var(--text-xs);
  color: var(--color-accent);
  background: var(--color-accent-soft);
  padding: 3px 8px;
  border-radius: var(--radius-sm);
}
.mdv-row-chev {
  flex: none;
  color: var(--color-text-faint);
}
.mdv-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: var(--space-5);
  text-align: center;
}
.mdv-err-text {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.mdv-empty-text {
  font-size: var(--text-sm);
  color: var(--color-text);
}
.mdv-empty-hint {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  line-height: 1.5;
}
.mdv-switch-list {
  display: flex;
  flex-direction: column;
  padding: 0 var(--space-3) var(--space-3);
}
.mdv-switch-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 52px;
  padding: 0 var(--space-3);
  border: none;
  border-radius: var(--radius-lg);
  background: transparent;
  font-family: var(--font-ui);
  color: var(--color-text);
  cursor: pointer;
  text-align: left;
}
.mdv-switch-row:disabled {
  opacity: 0.55;
  cursor: default;
}
.mdv-switch-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mdv-switch-meta {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
</style>
