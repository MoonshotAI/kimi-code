<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { RcDevice } from '@moonshot-ai/app-core/lib';
import { deviceUrl, readDeviceIdFromLocation, withRcQuery } from '@moonshot-ai/app-core/lib';
import { BottomSheet } from '@moonshot-ai/app-components';
import { Button, Icon, Spinner } from '@moonshot-ai/app-ui';
import type { RemoteControlController } from '../../composables/useRemoteControl';

const props = defineProps<{
  controller: RemoteControlController;
}>();

const emit = defineEmits<{
  openDevice: [deviceId: string];
}>();

const { t } = useI18n();

const status = computed(() => props.controller.status.value);
const devices = computed(() => props.controller.devices.value ?? []);
const urlDeviceId = readDeviceIdFromLocation(window.location);

function isCurrent(deviceId: string): boolean {
  return deviceId === status.value?.device_id || deviceId === urlDeviceId;
}

const currentDevice = computed<RcDevice | undefined>(
  () => devices.value.find((d) => isCurrent(d.device_id)) ?? undefined,
);
const currentLabel = computed(
  () =>
    currentDevice.value?.alias ||
    status.value?.device_name ||
    t('mobile.tabDevices'),
);
const currentOnline = computed(
  () => currentDevice.value?.status !== 'offline',
);

const orderedDevices = computed<RcDevice[]>(() =>
  [...devices.value].sort((a, b) => {
    const ca = isCurrent(a.device_id) ? 1 : 0;
    const cb = isCurrent(b.device_id) ? 1 : 0;
    if (ca !== cb) return cb - ca;
    if (a.status !== b.status) return a.status === 'online' ? -1 : 1;
    return a.alias.localeCompare(b.alias);
  }),
);

const switchSheetOpen = ref(false);

function switchToDevice(device: RcDevice): void {
  if (device.status !== 'online' || isCurrent(device.device_id)) return;
  switchSheetOpen.value = false;
  window.location.assign(withRcQuery(deviceUrl(device.device_id), window.location.search));
}

function platformName(raw: string): string {
  const v = raw.trim().toLowerCase();
  if (v === 'darwin' || v.includes('mac')) return 'macOS';
  if (v.includes('win')) return 'Windows';
  if (v.includes('linux') || v.includes('ubuntu') || v.includes('debian')) return 'Linux';
  return raw.trim() || '—';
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
                <span class="mdv-dot" :class="{ off: !currentOnline }" />
                <span>{{ currentOnline ? t('remoteControl.online') : t('remoteControl.offline') }}</span>
                <span>· {{ t('mobile.viewingCurrentDevice') }}</span>
              </div>
            </div>
          </div>
          <div class="mdv-cur-actions">
            <Button
              variant="secondary"
              size="sm"
              class="mdv-act-btn"
              @click="currentDevice && emit('openDevice', currentDevice.device_id)"
            >
              {{ t('mobile.viewQrLink') }}
            </Button>
            <Button variant="secondary" size="sm" class="mdv-act-btn" @click="switchSheetOpen = true">
              {{ t('mobile.switchDevice') }}
            </Button>
          </div>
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
            <Button variant="secondary" size="xs" @click="void props.controller.refreshDevices()">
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
                  <span class="mdv-row-title" :class="{ dim: d.status !== 'online' }">{{ d.alias }}</span>
                  <span class="mdv-row-sub">{{ platformName(d.platform) }} · {{ d.status === 'online' ? t('remoteControl.online') : t('remoteControl.offline') }}</span>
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
            v-for="d in orderedDevices"
            :key="d.device_id"
            type="button"
            class="mdv-switch-row"
            :disabled="d.status !== 'online' || isCurrent(d.device_id)"
            @click="switchToDevice(d)"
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
.mdv-act-btn {
  flex: 1;
  min-width: 0;
  font-size: var(--text-xs);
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
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
