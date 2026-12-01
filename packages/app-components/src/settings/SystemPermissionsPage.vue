<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import {
  useSystemPermissions,
  type SystemPermissionId,
  type SystemPermissionItem,
  type SystemPermissionStatus,
} from '@moonshot-ai/app-client/composables';
import { Badge, Button, Icon } from '@moonshot-ai/app-ui';
import type { IconName } from '@moonshot-ai/app-ui/icons';
import SettingsSubpage from './SettingsSubpage.vue';

defineProps<{ parentTitle: string }>();
const emit = defineEmits<{ back: [] }>();

const { t } = useI18n();
const { items, loading, busyId, error, refresh, request, openSettings } = useSystemPermissions();

const PERMISSION_ICONS: Record<SystemPermissionId, IconName> = {
  localNetwork: 'globe',
  screenRecording: 'screenshot',
  microphone: 'microphone',
  camera: 'camera',
  notifications: 'bell',
  folders: 'folder',
};

const STATUS_LABEL_KEYS: Record<SystemPermissionStatus, string> = {
  granted: 'settings.systemPermissions.status.granted',
  denied: 'settings.systemPermissions.status.denied',
  restricted: 'settings.systemPermissions.status.restricted',
  'not-determined': 'settings.systemPermissions.status.notDetermined',
  'on-demand': 'settings.systemPermissions.status.onDemand',
  unknown: 'settings.systemPermissions.status.unknown',
};

function badgeVariant(status: SystemPermissionStatus): 'success' | 'danger' | 'warning' | 'neutral' {
  if (status === 'granted') return 'success';
  if (status === 'denied') return 'danger';
  if (status === 'restricted') return 'warning';
  return 'neutral';
}

function extraHintKey(item: SystemPermissionItem): string | null {
  if (item.status === 'restricted') return 'settings.systemPermissions.restrictedHint';
  if (item.id === 'screenRecording' && item.requiresRestart === true) {
    return 'settings.systemPermissions.screenRecordingRestartHint';
  }
  if (item.id === 'localNetwork') {
    if (item.status === 'not-determined') return 'settings.systemPermissions.localNetworkUnprobedHint';
    if (item.status === 'denied') return 'settings.systemPermissions.localNetworkDeniedHint';
  }
  if (item.id === 'notifications' && item.status === 'denied') {
    return 'settings.systemPermissions.notificationsDeniedHint';
  }
  return null;
}

function onAction(item: SystemPermissionItem): void {
  if (item.action === 'request') void request(item.id);
  else if (item.action === 'open-settings') void openSettings(item.id);
}
</script>

<template>
  <SettingsSubpage
    :parent-title="parentTitle"
    :title="t('settings.systemPermissions.title')"
    :description="t('settings.systemPermissions.description')"
    fit
    @back="emit('back')"
  >
    <div class="sp-sections">
      <p v-if="error !== null" class="sp-error" role="alert">
        {{ t(error === 'load-failed' ? 'settings.systemPermissions.loadFailed' : 'settings.systemPermissions.actionFailed') }}
      </p>
      <section class="sp-sec">
        <div class="sp-sec-head">
          <div class="sp-sec-heading">
            <h4 class="sec-title">{{ t('settings.systemPermissions.appGroup') }}</h4>
            <span class="sp-sec-desc">{{ t('settings.systemPermissions.appGroupHint') }}</span>
          </div>
          <Button
            size="xs"
            variant="secondary"
            icon="refresh"
            :loading="loading && busyId === null"
            :disabled="busyId !== null"
            @click="refresh"
          >
            {{ t('settings.systemPermissions.refresh') }}
          </Button>
        </div>
        <div class="settings-group">
          <div v-for="item in items" :key="item.id" class="row sp-row" :data-permission-id="item.id">
            <span class="sp-icon" aria-hidden="true">
              <Icon :name="PERMISSION_ICONS[item.id]" size="md" />
            </span>
            <div class="sp-info">
              <span class="sp-title">{{ t(`settings.systemPermissions.items.${item.id}.title`) }}</span>
              <p class="sp-desc">{{ t(`settings.systemPermissions.items.${item.id}.description`) }}</p>
              <p v-if="extraHintKey(item)" class="sp-note">{{ t(extraHintKey(item)!) }}</p>
            </div>
            <div class="sp-actions">
              <Badge
                :variant="badgeVariant(item.status)"
                :dot="item.status === 'granted' || item.status === 'denied'"
                size="sm"
              >
                {{ t(STATUS_LABEL_KEYS[item.status]) }}
              </Badge>
              <Button
                v-if="item.action !== 'none'"
                size="xs"
                :variant="item.action === 'request' ? 'primary' : 'secondary'"
                :loading="busyId === item.id"
                :disabled="busyId !== null"
                @click="onAction(item)"
              >
                {{
                  t(
                    item.action === 'request'
                      ? 'settings.systemPermissions.request'
                      : 'settings.systemPermissions.openSettings',
                  )
                }}
              </Button>
            </div>
          </div>
        </div>
      </section>
    </div>
  </SettingsSubpage>
</template>

<style scoped src="./settings-common.css"></style>

<style scoped>
.sp-sections {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}
.sp-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}
.sp-sec-heading {
  display: flex;
  flex-direction: column;
  gap: var(--space-05);
  min-width: 0;
}
.sp-sec-heading .sec-title {
  margin-bottom: 0;
}
.sp-sec-desc {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--color-text-faint);
}
.sp-row {
  align-items: flex-start;
}
.sp-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-md);
  background: var(--color-surface-sunken);
  color: var(--color-text-muted);
}
.sp-info {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}
.sp-title {
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-option-label);
  line-height: var(--leading-normal);
  color: var(--color-text);
}
.sp-desc,
.sp-note {
  margin: 0;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  overflow-wrap: anywhere;
}
.sp-desc {
  color: var(--color-text-muted);
}
.sp-note {
  color: var(--color-text-faint);
}
.sp-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  max-width: 48%;
}
.sp-error {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-danger);
}
@media (max-width: 720px) {
  .sp-row {
    flex-wrap: wrap;
  }
  .sp-actions {
    width: 100%;
    max-width: none;
    padding-left: 44px;
    justify-content: flex-start;
  }
}
</style>
