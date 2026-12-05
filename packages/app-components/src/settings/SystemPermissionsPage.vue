<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import {
  useSystemPermissions,
  type SystemPermissionAction,
  type SystemPermissionItem,
  type SystemPermissionStatus,
} from '@moonshot-ai/app-client/composables';
import { Badge, Button } from '@moonshot-ai/app-ui';
import SettingsSubpage from './SettingsSubpage.vue';

defineProps<{ parentTitle: string }>();
const emit = defineEmits<{ back: [] }>();

const { t } = useI18n();
const { items, busyId, error, request, openSettings } = useSystemPermissions();

const STATUS_LABEL_KEYS: Record<SystemPermissionStatus, string> = {
  granted: 'settings.systemPermissions.status.granted',
  denied: 'settings.systemPermissions.status.denied',
  restricted: 'settings.systemPermissions.status.restricted',
  'not-determined': 'settings.systemPermissions.status.notDetermined',
  'on-demand': 'settings.systemPermissions.status.onDemand',
  unknown: 'settings.systemPermissions.status.unknown',
};

const ACTION_LABEL_KEYS: Record<Exclude<SystemPermissionAction, 'none'>, string> = {
  check: 'settings.systemPermissions.checkPermission',
  request: 'settings.systemPermissions.request',
  'open-settings': 'settings.systemPermissions.openSettings',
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
  if (item.id === 'folderAccess') return 'settings.systemPermissions.folderAccessHint';
  return null;
}

function onAction(item: SystemPermissionItem): void {
  if (item.action === 'open-settings') void openSettings(item.id);
  else if (item.action !== 'none') void request(item.id);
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
      <div class="settings-group">
        <div v-for="item in items" :key="item.id" class="row" :data-permission-id="item.id">
          <span class="rlabel sp-label">
            {{ t(`settings.systemPermissions.items.${item.id}.title`) }}
            <span class="hint">{{ t(`settings.systemPermissions.items.${item.id}.description`) }}</span>
            <span v-if="extraHintKey(item)" class="hint">{{ t(extraHintKey(item)!) }}</span>
          </span>
          <div class="sp-actions">
            <Badge
              v-if="item.status !== null"
              :variant="badgeVariant(item.status)"
              :dot="item.status === 'granted' || item.status === 'denied'"
              size="sm"
            >
              {{ t(STATUS_LABEL_KEYS[item.status]) }}
            </Badge>
            <Button
              v-if="item.action !== 'none'"
              size="xs"
              :variant="item.action === 'open-settings' ? 'secondary' : 'primary'"
              :loading="busyId === item.id"
              :disabled="busyId !== null"
              @click="onAction(item)"
            >
              {{ t(ACTION_LABEL_KEYS[item.action]) }}
            </Button>
          </div>
        </div>
      </div>
    </div>
  </SettingsSubpage>
</template>

<style scoped src="./settings-common.css"></style>

<style scoped>
.sp-sections {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.sp-label {
  flex: 1;
  min-width: 0;
  gap: var(--space-1);
}
.hint {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: var(--leading-normal);
  color: var(--color-text-faint);
  overflow-wrap: anywhere;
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
  .settings-group > .row {
    flex-wrap: wrap;
  }
  .sp-actions {
    width: 100%;
    max-width: none;
    justify-content: flex-start;
  }
}
</style>
